// Browser tools as a pi extension: a thin mirror of Playwright's `page` API.
// Names and parameters follow Playwright so the model's existing Playwright knowledge transfers
// (`page.goto` -> page_goto, `locator.fill` -> page_fill, ...). Everything goes through the
// BrowserAdapter; this module never imports Playwright.

import type { BrowserAdapter } from "@oab/browser-adapter";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";

/** Every browser tool that acts on a page (local mode). The host uses this as the active-tool allowlist. */
export const BROWSER_TOOL_NAMES = [
  "list_tabs",
  "page_goto",
  "page_click",
  "page_click_link",
  "page_fill",
  "page_type",
  "page_press",
  "page_select_option",
  "page_hover",
  "page_scroll_into_view",
  "page_inner_text",
  "page_read",
  "page_wait_for",
  "page_screenshot",
  "page_evaluate",
] as const;

/** Read-and-browse tools for chat mode (ADR 0005): reading, navigating, following links. */
export const CHAT_TOOL_NAMES = ["list_tabs", "page_goto", "page_click_link", "page_scroll_into_view", "page_inner_text", "page_read", "page_wait_for", "page_screenshot", "page_evaluate"] as const;

/** pi's built-in computer tools, enabled only in local mode. */
export const COMPUTER_TOOL_NAMES = ["bash", "read", "write", "edit"] as const;

export interface BrowserToolsHost {
  /** The adapter that owns the CDP connection to the shell. */
  adapter: BrowserAdapter;
  /** Re-reads the tab registry from the shell (tab list plus which tab is active). */
  refreshTabs(): Promise<void>;
}

const TAB_PARAM = {
  type: "string",
  description: "Tab id from list_tabs. Defaults to the active tab.",
};

function schema(properties: Record<string, unknown>, required: string[] = []) {
  return { type: "object", properties, required };
}

async function resolvePage(host: BrowserToolsHost, tabId: string | undefined) {
  const target = tabId ?? host.adapter.activeTab()?.id;
  if (!target) throw new Error("no tab available; call list_tabs");
  const page = await host.adapter.pageFor(target);
  if (!page) throw new Error(`tab ${target} is not reachable`);
  return page;
}

const text = (value: string) => ({ content: [{ type: "text" as const, text: value }], details: {} });

/** Registers the browser tools (see BROWSER_TOOL_NAMES). */
export function createBrowserTools(host: BrowserToolsHost): ExtensionFactory {
  return (pi) => {
    pi.registerTool({
      name: "list_tabs",
      label: "List tabs",
      description: "Lists the shell's tabs with their ids, urls and titles. Call this first to find a tab.",
      parameters: schema({}),
      async execute() {
        await host.refreshTabs();
        const tabs = host.adapter.tabs();
        const active = host.adapter.activeTab()?.id;
        return text(JSON.stringify(tabs.map((t) => ({ ...t, active: t.id === active }))));
      },
    });

    pi.registerTool({
      name: "page_goto",
      label: "Page goto",
      description: "Mirrors Playwright page.goto(url): navigates the tab and waits for load.",
      parameters: schema({ url: { type: "string", description: "Absolute URL." }, tab: TAB_PARAM }, ["url"]),
      async execute(_id, input: { url: string; tab?: string }) {
        const page = await resolvePage(host, input.tab);
        await page.goto(input.url, { waitUntil: "load" });
        return text(`navigated to ${page.url()}`);
      },
    });

    pi.registerTool({
      name: "page_click_link",
      label: "Click link",
      description: "Follows a link: clicks the anchor (or an element inside one) selected by the CSS selector, like locator(selector).click(). Fails if the target is not a link; use it to open search results and pages.",
      parameters: schema({ selector: { type: "string", description: "CSS selector of an anchor." }, tab: TAB_PARAM }, ["selector"]),
      async execute(_id, input: { selector: string; tab?: string }) {
        const page = await resolvePage(host, input.tab);
        const locator = page.locator(input.selector).first();
        const href = await locator.evaluate((element) => (element.closest("a[href]") ? element.closest("a[href]")!.getAttribute("href") : null));
        if (!href) throw new Error(`${input.selector} is not inside a link; page_click_link only follows anchors`);
        await locator.click();
        return text(`followed link ${href}`);
      },
    });

    pi.registerTool({
      name: "page_click",
      label: "Page click",
      description: "Mirrors Playwright locator(selector).click(): auto-waits for the element to be visible and enabled.",
      parameters: schema({ selector: { type: "string", description: "CSS selector." }, tab: TAB_PARAM }, ["selector"]),
      async execute(_id, input: { selector: string; tab?: string }) {
        const page = await resolvePage(host, input.tab);
        await page.locator(input.selector).click();
        return text(`clicked ${input.selector}`);
      },
    });

    pi.registerTool({
      name: "page_fill",
      label: "Page fill",
      description: "Mirrors Playwright locator(selector).fill(value): focuses the input and sets its value.",
      parameters: schema(
        { selector: { type: "string", description: "CSS selector of an input or textarea." }, value: { type: "string" }, tab: TAB_PARAM },
        ["selector", "value"],
      ),
      async execute(_id, input: { selector: string; value: string; tab?: string }) {
        const page = await resolvePage(host, input.tab);
        await page.locator(input.selector).fill(input.value);
        return text(`filled ${input.selector}`);
      },
    });

    pi.registerTool({
      name: "page_inner_text",
      label: "Page inner text",
      description: "Mirrors Playwright locator(selector).innerText(): returns the visible text of the first match.",
      parameters: schema({ selector: { type: "string", description: "CSS selector." }, tab: TAB_PARAM }, ["selector"]),
      async execute(_id, input: { selector: string; tab?: string }) {
        const page = await resolvePage(host, input.tab);
        return text(await page.locator(input.selector).first().innerText());
      },
    });

    pi.registerTool({
      name: "page_type",
      label: "Page type",
      description: "Mirrors Playwright locator(selector).pressSequentially(text): types character by character into the focused input, triggering key events (use this for search boxes and autocomplete).",
      parameters: schema(
        { selector: { type: "string", description: "CSS selector of an input." }, text: { type: "string" }, delay: { type: "number", description: "Delay between keys in ms. Defaults to 0." }, tab: TAB_PARAM },
        ["selector", "text"],
      ),
      async execute(_id, input: { selector: string; text: string; delay?: number; tab?: string }) {
        const page = await resolvePage(host, input.tab);
        await page.locator(input.selector).pressSequentially(input.text, { delay: input.delay ?? 0 });
        return text(`typed ${input.text.length} chars into ${input.selector}`);
      },
    });

    pi.registerTool({
      name: "page_press",
      label: "Page press",
      description: "Mirrors Playwright locator(selector).press(key): presses a key on the element, e.g. Enter, ArrowDown, Escape.",
      parameters: schema({ selector: { type: "string" }, key: { type: "string", description: "Key name such as Enter, Tab, ArrowDown." }, tab: TAB_PARAM }, ["selector", "key"]),
      async execute(_id, input: { selector: string; key: string; tab?: string }) {
        const page = await resolvePage(host, input.tab);
        await page.locator(input.selector).press(input.key);
        return text(`pressed ${input.key} on ${input.selector}`);
      },
    });

    pi.registerTool({
      name: "page_select_option",
      label: "Page select option",
      description: "Mirrors Playwright locator(selector).selectOption(value): picks an option in a <select> by value or label.",
      parameters: schema(
        { selector: { type: "string" }, value: { type: "string", description: "Option value or visible label." }, tab: TAB_PARAM },
        ["selector", "value"],
      ),
      async execute(_id, input: { selector: string; value: string; tab?: string }) {
        const page = await resolvePage(host, input.tab);
        await page.locator(input.selector).selectOption({ value: input.value }).catch(() => page.locator(input.selector).selectOption({ label: input.value }));
        return text(`selected ${input.value} in ${input.selector}`);
      },
    });

    pi.registerTool({
      name: "page_hover",
      label: "Page hover",
      description: "Mirrors Playwright locator(selector).hover(): moves the mouse over the element (opens menus and tooltips).",
      parameters: schema({ selector: { type: "string" }, tab: TAB_PARAM }, ["selector"]),
      async execute(_id, input: { selector: string; tab?: string }) {
        const page = await resolvePage(host, input.tab);
        await page.locator(input.selector).hover();
        return text(`hovered ${input.selector}`);
      },
    });

    pi.registerTool({
      name: "page_scroll_into_view",
      label: "Page scroll into view",
      description: "Mirrors Playwright locator(selector).scrollIntoViewIfNeeded().",
      parameters: schema({ selector: { type: "string" }, tab: TAB_PARAM }, ["selector"]),
      async execute(_id, input: { selector: string; tab?: string }) {
        const page = await resolvePage(host, input.tab);
        await page.locator(input.selector).first().scrollIntoViewIfNeeded();
        return text(`scrolled ${input.selector} into view`);
      },
    });

    pi.registerTool({
      name: "page_read",
      label: "Page read",
      description: "Mirrors locator(\"body\").innerText(): returns the page's visible text (trimmed to maxChars) so you can read the content. Prefer this over page_inner_text when you need the whole page.",
      parameters: schema({ maxChars: { type: "number", description: "Defaults to 8000." }, tab: TAB_PARAM }),
      async execute(_id, input: { maxChars?: number; tab?: string }) {
        const page = await resolvePage(host, input.tab);
        const limit = input.maxChars ?? 8000;
        const body = (await page.locator("body").innerText()).trim();
        return text(body.length > limit ? `${body.slice(0, limit)}\n… [truncated, ${body.length - limit} more chars]` : body);
      },
    });

    pi.registerTool({
      name: "page_wait_for",
      label: "Page wait for",
      description: "Mirrors Playwright locator(selector).waitFor({ state }): waits until the element is in the given state.",
      parameters: schema(
        {
          selector: { type: "string", description: "CSS selector." },
          state: { type: "string", enum: ["visible", "hidden", "attached", "detached"], description: "Defaults to visible." },
          tab: TAB_PARAM,
        },
        ["selector"],
      ),
      async execute(_id, input: { selector: string; state?: "visible" | "hidden" | "attached" | "detached"; tab?: string }) {
        const page = await resolvePage(host, input.tab);
        await page.locator(input.selector).first().waitFor({ state: input.state ?? "visible" });
        return text(`${input.selector} is ${input.state ?? "visible"}`);
      },
    });

    pi.registerTool({
      name: "page_screenshot",
      label: "Page screenshot",
      description: "Mirrors Playwright page.screenshot(): returns a PNG of the tab's viewport for you to look at.",
      parameters: schema({ tab: TAB_PARAM }),
      async execute(_id, input: { tab?: string }) {
        const page = await resolvePage(host, input.tab);
        const png = await page.screenshot({ type: "png" });
        return { content: [{ type: "image", data: png.toString("base64"), mimeType: "image/png" }], details: {} };
      },
    });

    pi.registerTool({
      name: "page_evaluate",
      label: "Page evaluate",
      description: "Mirrors Playwright page.evaluate(expression): runs a JavaScript expression in the page and returns its JSON-serialisable result. Escape hatch for anything the other page_* tools do not cover.",
      parameters: schema({ expression: { type: "string", description: "A JavaScript expression evaluated in the page." }, tab: TAB_PARAM }, ["expression"]),
      async execute(_id, input: { expression: string; tab?: string }) {
        const page = await resolvePage(host, input.tab);
        const result = await page.evaluate(input.expression);
        return text(JSON.stringify(result ?? null));
      },
    });
  };
}

export type { TabInfo } from "@oab/browser-adapter";
