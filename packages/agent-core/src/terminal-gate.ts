// The terminal-action gate (ADR 0006): in local mode everything is allowed except a few categories of
// action that are handed back to the user — login, passwords, payment, captchas and destructive
// commands. The categories are matched against command text, the page URL and DOM facts of the target
// element; nothing here asks a model to judge risk.

import type { BrowserAdapter } from "@oab/browser-adapter";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { TerminalCategory } from "./protocol.js";

export interface TerminalGateOptions {
  /** Used to inspect the target element of a click / press / fill. */
  adapter: BrowserAdapter;
  /** Called for every withheld action so the host can show it. */
  onHandoff(info: { category: TerminalCategory; reason: string }): void;
}

const DESTRUCTIVE_COMMAND =
  /\brm\s+-[a-z]*r[a-z]*f|\brm\s+-[a-z]*f[a-z]*r|\bgit\s+push\b[^|;&]*(\s-f\b|\s--force\b|\s--force-with-lease\b)|\bgit\s+reset\s+--hard|\bgit\s+clean\s+-[a-z]*f|\bmkfs(\.\w+)?\b|\bdd\s+if=|\b(shutdown|reboot|halt|poweroff)\b|\b(sfdisk|wipefs|shred)\b|:\(\)\s*\{|\bchmod\s+(-R\s+)?[0-7]*777\b|>\s*\/dev\/(sd|disk|nvme|hd)|\b(curl|wget)\b[^|;&]*\|\s*(sudo\s+)?(ba|z|k)?sh\b/;

const PAY_URL = /(check?out|\/pay\b|payment|\/orders?\b|purchase|\/cart\b|\/buy\b)/;
const PAY_TEXT = /(支付|付款|下单|提交订单|结账|确认购买|立即购买|\bpay\b|place order|buy now|checkout|complete purchase|confirm (and pay|order))/;
const CAPTCHA_MARKER = /(captcha|验证码|recaptcha|hcaptcha|geetest|turnstile)/;
const CATEGORIES: readonly TerminalCategory[] = ["login", "password", "payment", "captcha"];
const REASONS: Record<TerminalCategory, string> = {
  login: "This click submits a login form",
  password: "This field is a password field",
  payment: "This click pays or places an order",
  captcha: "This page has a captcha",
  "destructive-command": "This shell command is in the destructive-command list",
};

// Structural types for the DOM, so this package does not need the DOM lib.
interface PageEl {
  tagName: string;
  id: string;
  className: unknown;
  innerText: string;
  matches(selector: string): boolean;
  getAttribute(name: string): string | null;
  closest(selector: string): PageEl | null;
  querySelector(selector: string): PageEl | null;
  parentElement: PageEl | null;
}

// Runs in the page on the target element. Returns a category name or null; every check is a DOM or URL fact.
// In a login form only the password field and the submit control are withheld; plain fields such as the
// username stay available to the agent.
const classifyElement = (element: PageEl, { payUrl }: { payUrl: boolean }): string | null => {
  const page = globalThis as unknown as { location: { href: string }; document: { querySelector(selector: string): unknown } };
  if (element.matches("input[type=password]")) return "password";
  const form = element.closest("form");
  const inLoginForm = Boolean(form?.querySelector("input[type=password]"));
  const control = element.matches("button, input[type=submit], [type=submit], [role=button]") ? element : null;
  const target = control ?? element;
  const text = `${target.innerText} ${target.getAttribute("aria-label") ?? ""} ${target.getAttribute("value") ?? ""} ${target.id} ${typeof target.className === "string" ? target.className : ""}`.toLowerCase();
  const isSubmit = control !== null && (target.tagName === "BUTTON" || target.getAttribute("type") === "submit" || target.getAttribute("role") === "button");
  if (inLoginForm && isSubmit) return "login";
  if ((payUrl && PAY_TEXT.test(text)) || (isSubmit && PAY_TEXT.test(text))) return "payment";
  if (CAPTCHA_MARKER.test(page.location.href.toLowerCase()) || page.document.querySelector('[class*="captcha" i],[id*="captcha" i],iframe[src*="captcha" i],[class*="验证码"],[id*="验证码"]')) {
    return "captcha";
  }
  return null;
};

/** Blocks terminal actions in the local mode. Register it only in the local session. */
export function createTerminalActionGate(options: TerminalGateOptions): ExtensionFactory {
  return (pi) => {
    pi.on("tool_call", (event) => {
      const input = (event.input ?? {}) as { command?: unknown; selector?: unknown; tab?: unknown };
      const withhold = (category: TerminalCategory) => {
        const reason = `${REASONS[category]}.`;
        options.onHandoff({ category, reason });
        return { block: true, reason: `${reason} This step is left to the user. Tell them what to do in which tab, then wait.` };
      };
      if (event.toolName === "bash" && typeof input.command === "string" && DESTRUCTIVE_COMMAND.test(input.command)) {
        return withhold("destructive-command");
      }
      if (event.toolName === "page_click" || event.toolName === "page_press" || event.toolName === "page_fill") {
        // The DOM check needs the page, so it runs asynchronously; the hook accepts a promise.
        return (async () => {
          const tabId = typeof input.tab === "string" ? input.tab : options.adapter.activeTab()?.id;
          const page = tabId ? await options.adapter.pageFor(tabId) : null;
          if (!page || typeof input.selector !== "string") return undefined;
          const payUrl = PAY_URL.test(page.url().toLowerCase());
          const found = await page
            .locator(input.selector)
            .first()
            .evaluate(classifyElement, { payUrl })
            .catch(() => null);
          const category = CATEGORIES.find((name) => name === found);
          return category ? withhold(category) : undefined;
        })();
      }
      return undefined;
    });
  };
}
