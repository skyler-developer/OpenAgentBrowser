// Browser tools as a pi extension: a thin mirror of Playwright's `page` API.
// Names and parameters follow Playwright so the model's existing Playwright knowledge transfers
// (`page.goto` -> page_goto, `locator.fill` -> page_fill, ...). Everything goes through the
// BrowserAdapter; this module never imports Playwright.

import { extractPageContext, type BrowserAdapter, type FrameLocator, type Locator, type Page } from "@pibrowser/browser-adapter";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";

export interface BrowserToolsHost {
  /** The adapter that owns the CDP connection to the shell. */
  adapter: BrowserAdapter;
  /** Re-reads the tab registry from the shell (tab list plus which tab is active). */
  refreshTabs(): Promise<void>;
}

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
  "page_scroll",
  "page_scroll_into_view",
  "page_keyboard_type",
  "page_key_press",
  "page_inner_text",
  "page_read",
  "page_markdown",
  "page_wait_for",
  "page_screenshot",
  "page_evaluate",
] as const;

/** Read-and-browse tools for chat mode (ADR 0005): reading, navigating, following links; pi's read is for the network logs (ADR 0008). */
export const CHAT_TOOL_NAMES = ["list_tabs", "page_goto", "page_click_link", "page_scroll", "page_scroll_into_view", "page_inner_text", "page_read", "page_markdown", "page_wait_for", "page_screenshot", "page_evaluate", "read"] as const;

/** pi's built-in computer tools, enabled only in local mode. */
export const COMPUTER_TOOL_NAMES = ["bash", "read", "write", "edit"] as const;

const TAB_PARAM = { type: "string", description: "Tab id from list_tabs. Defaults to the active tab." };
// Nested iframes: one selector per level, outermost first.
const FRAME_PARAM = {
  type: "array",
  items: { type: "string" },
  description: "CSS selectors of nested iframes to act inside, outermost first, e.g. ['#outer', '#inner']. Omit for the top document.",
};

function schema(properties: Record<string, unknown>, required: string[] = []) {
  return { type: "object", properties, required };
}

interface Target {
  page: Page;
  /** Top document (the page) or a chain of iframes. Both offer `locator()`. */
  scope: Page | FrameLocator;
}

interface ToolInput {
  tab?: string;
  frame?: string[];
}

async function resolveTarget(host: BrowserToolsHost, input: ToolInput): Promise<Target> {
  const tabId = input.tab ?? host.adapter.activeTab()?.id;
  if (!tabId) throw new Error("no tab available; call list_tabs");
  const page = await host.adapter.pageFor(tabId);
  if (!page) throw new Error(`tab ${tabId} is not reachable`);
  assertAgentPageUrl(page.url());
  let scope: Page | FrameLocator = page;
  for (const selector of input.frame ?? []) {
    scope = scope.frameLocator(selector);
    const protocol = await scope.locator(":root").evaluate((element) => element.ownerDocument.location?.protocol);
    if (protocol === "chrome-extension:") throw new Error(EXTENSION_ISOLATION_ERROR);
  }
  return { page, scope };
}

const locator = (target: Target, selector: string): Locator => target.scope.locator(selector);

const text = (value: string) => ({ content: [{ type: "text" as const, text: value }], details: {} });

/** Registers the browser tools (see BROWSER_TOOL_NAMES). */
export function createBrowserTools(host: BrowserToolsHost): ExtensionFactory {
  return (pi) => {
    pi.registerTool({
      name: "list_tabs",
      label: "List tabs",
      description: "Lists the shell's tabs with their ids, urls and titles. Call this first to find a tab.",
      parameters: schema({}),
      // Codemode scripts receive `structuredContent` as parsed JSON instead of the text body
      // (pi 1.10 codemode contract); direct calls keep the text body unchanged.
      outputSchema: {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: { type: "string" },
            targetId: { type: "string" },
            url: { type: "string" },
            title: { type: "string" },
            active: { type: "boolean" },
          },
          required: ["id", "targetId", "url", "title", "active"],
        },
      },
      async execute() {
        await host.refreshTabs();
        const tabs = host.adapter.tabs();
        const active = host.adapter.activeTab()?.id;
        const output = tabs.map((t) => ({ ...t, active: t.id === active }));
        return { content: [{ type: "text" as const, text: JSON.stringify(output) }], structuredContent: output, details: {} };
      },
    });

    pi.registerTool({
      name: "page_goto",
      label: "Page goto",
      description: "Mirrors Playwright page.goto(url): navigates the tab and waits for load.",
      parameters: schema({ url: { type: "string", description: "Absolute URL." }, tab: TAB_PARAM }, ["url"]),
      async execute(_id, input: { url: string; tab?: string }) {
        assertAgentPageUrl(input.url);
        const { page } = await resolveTarget(host, input);
        await page.goto(input.url, { waitUntil: "load" });
        const url = page.url();
        assertAgentPageUrl(url);
        return text(`navigated to ${url}`);
      },
    });

    pi.registerTool({
      name: "page_click_link",
      label: "Click link",
      description: "Follows a link: clicks the anchor (or an element inside one) selected by the CSS selector, like locator(selector).click(). Fails if the target is not a link; use it to open search results and pages.",
      parameters: schema({ selector: { type: "string", description: "CSS selector of an anchor." }, tab: TAB_PARAM, frame: FRAME_PARAM }, ["selector"]),
      async execute(_id, input: ToolInput & { selector: string }) {
        const target = await resolveTarget(host, input);
        const link = locator(target, input.selector).first();
        const href = await link.evaluate((element) => element.closest<HTMLAnchorElement>("a[href]")?.href ?? null);
        if (!href) throw new Error(`${input.selector} is not inside a link; page_click_link only follows anchors`);
        assertAgentPageUrl(href);
        await link.click();
        assertAgentPageUrl(target.page.url());
        return text(`followed link ${href}`);
      },
    });

    pi.registerTool({
      name: "page_click",
      label: "Page click",
      description: "Mirrors Playwright locator(selector).click({ force }): auto-waits for the element to be visible and enabled. Set force to skip those checks when the element is covered by its own child (canvas widgets, terminals).",
      parameters: schema({ selector: { type: "string", description: "CSS selector." }, force: { type: "boolean", description: "Skip actionability checks. Defaults to false." }, tab: TAB_PARAM, frame: FRAME_PARAM }, ["selector"]),
      async execute(_id, input: ToolInput & { selector: string; force?: boolean }) {
        const target = await resolveTarget(host, input);
        await locator(target, input.selector).click({ force: input.force ?? false });
        return text(`clicked ${input.selector}`);
      },
    });

    pi.registerTool({
      name: "page_fill",
      label: "Page fill",
      description: "Mirrors Playwright locator(selector).fill(value): focuses the input and sets its value.",
      parameters: schema(
        { selector: { type: "string", description: "CSS selector of an input or textarea." }, value: { type: "string" }, tab: TAB_PARAM, frame: FRAME_PARAM },
        ["selector", "value"],
      ),
      async execute(_id, input: ToolInput & { selector: string; value: string }) {
        const target = await resolveTarget(host, input);
        await locator(target, input.selector).fill(input.value);
        return text(`filled ${input.selector}`);
      },
    });

    pi.registerTool({
      name: "page_type",
      label: "Page type",
      description: "Mirrors Playwright locator(selector).pressSequentially(text): types character by character into the input, triggering key events (use this for search boxes and autocomplete).",
      parameters: schema(
        { selector: { type: "string", description: "CSS selector of an input." }, text: { type: "string" }, delay: { type: "number", description: "Delay between keys in ms. Defaults to 0." }, tab: TAB_PARAM, frame: FRAME_PARAM },
        ["selector", "text"],
      ),
      async execute(_id, input: ToolInput & { selector: string; text: string; delay?: number }) {
        const target = await resolveTarget(host, input);
        await locator(target, input.selector).pressSequentially(input.text, { delay: input.delay ?? 0 });
        return text(`typed ${input.text.length} chars into ${input.selector}`);
      },
    });

    pi.registerTool({
      name: "page_press",
      label: "Page press",
      description: "Mirrors Playwright locator(selector).press(key): presses a key on the element, e.g. Enter, ArrowDown, Escape.",
      parameters: schema({ selector: { type: "string" }, key: { type: "string", description: "Key name such as Enter, Tab, ArrowDown." }, tab: TAB_PARAM, frame: FRAME_PARAM }, ["selector", "key"]),
      async execute(_id, input: ToolInput & { selector: string; key: string }) {
        const target = await resolveTarget(host, input);
        await locator(target, input.selector).press(input.key);
        return text(`pressed ${input.key} on ${input.selector}`);
      },
    });

    pi.registerTool({
      name: "page_keyboard_type",
      label: "Keyboard type",
      description: "Mirrors Playwright page.keyboard.type(text): types into whatever currently has focus, with no selector. Use it for widgets that take keys without a visible input (terminals, editors, canvases); click the widget first to focus it.",
      parameters: schema({ text: { type: "string" }, delay: { type: "number", description: "Delay between keys in ms. Defaults to 0." }, tab: TAB_PARAM }, ["text"]),
      async execute(_id, input: ToolInput & { text: string; delay?: number }) {
        const { page } = await resolveTarget(host, input);
        await page.keyboard.type(input.text, { delay: input.delay ?? 0 });
        return text(`typed ${input.text.length} chars into the focused element`);
      },
    });

    pi.registerTool({
      name: "page_key_press",
      label: "Key press",
      description: "Mirrors Playwright page.keyboard.press(key): presses a key on whatever currently has focus, e.g. Enter, ArrowUp, Control+C.",
      parameters: schema({ key: { type: "string", description: "Key name such as Enter, Tab, ArrowUp, Control+c." }, tab: TAB_PARAM }, ["key"]),
      async execute(_id, input: ToolInput & { key: string }) {
        const { page } = await resolveTarget(host, input);
        await page.keyboard.press(input.key);
        return text(`pressed ${input.key}`);
      },
    });

    pi.registerTool({
      name: "page_select_option",
      label: "Page select option",
      description: "Mirrors Playwright locator(selector).selectOption(value): picks an option in a <select> by value or label.",
      parameters: schema(
        { selector: { type: "string" }, value: { type: "string", description: "Option value or visible label." }, tab: TAB_PARAM, frame: FRAME_PARAM },
        ["selector", "value"],
      ),
      async execute(_id, input: ToolInput & { selector: string; value: string }) {
        const target = await resolveTarget(host, input);
        await locator(target, input.selector)
          .selectOption({ value: input.value })
          .catch(() => locator(target, input.selector).selectOption({ label: input.value }));
        return text(`selected ${input.value} in ${input.selector}`);
      },
    });

    pi.registerTool({
      name: "page_hover",
      label: "Page hover",
      description: "Mirrors Playwright locator(selector).hover(): moves the mouse over the element (opens menus and tooltips).",
      parameters: schema({ selector: { type: "string" }, tab: TAB_PARAM, frame: FRAME_PARAM }, ["selector"]),
      async execute(_id, input: ToolInput & { selector: string }) {
        const target = await resolveTarget(host, input);
        await locator(target, input.selector).hover();
        return text(`hovered ${input.selector}`);
      },
    });

    pi.registerTool({
      name: "page_scroll",
      label: "Page scroll",
      description: "Scrolls the page, or a scroll container chosen by selector, by a relative amount (x, y) or to an absolute position (left, top) in pixels. Mirrors element.scrollBy / window.scrollTo. Use it for long and virtualised lists whose rows are only rendered near the viewport.",
      parameters: schema(
        {
          selector: { type: "string", description: "CSS selector of the scroll container. Omit to scroll the page." },
          x: { type: "number" },
          y: { type: "number" },
          left: { type: "number", description: "Absolute scrollLeft; overrides x." },
          top: { type: "number", description: "Absolute scrollTop; overrides y." },
          tab: TAB_PARAM,
          frame: FRAME_PARAM,
        },
        [],
      ),
      async execute(_id, input: ToolInput & { selector?: string; x?: number; y?: number; left?: number; top?: number }) {
        const target = await resolveTarget(host, input);
        const args = { x: input.x ?? 0, y: input.y ?? 0, left: input.left ?? null, top: input.top ?? null };
        const position = await target.scope.locator("body").evaluate((_, p: { selector?: string; args: typeof args }) => {
          const root = document.scrollingElement ?? document.body;
          const el = p.selector ? document.querySelector(p.selector) : root;
          if (!el) throw new Error(`no element matches ${p.selector}`);
          const isWindow = el === root || el === document.body;
          if (p.args.left !== null || p.args.top !== null) {
            if (isWindow) window.scrollTo(p.args.left ?? window.scrollX, p.args.top ?? window.scrollY);
            else el.scrollTo(p.args.left ?? el.scrollLeft, p.args.top ?? el.scrollTop);
          } else if (isWindow) window.scrollBy(p.args.x, p.args.y);
          else el.scrollBy(p.args.x, p.args.y);
          return { left: isWindow ? window.scrollX : el.scrollLeft, top: isWindow ? window.scrollY : el.scrollTop };
        }, { selector: input.selector, args });
        return text(`scrolled to left=${Math.round(position.left)} top=${Math.round(position.top)}`);
      },
    });

    pi.registerTool({
      name: "page_scroll_into_view",
      label: "Scroll into view",
      description: "Mirrors Playwright locator(selector).scrollIntoViewIfNeeded().",
      parameters: schema({ selector: { type: "string" }, tab: TAB_PARAM, frame: FRAME_PARAM }, ["selector"]),
      async execute(_id, input: ToolInput & { selector: string }) {
        const target = await resolveTarget(host, input);
        await locator(target, input.selector).first().scrollIntoViewIfNeeded();
        return text(`scrolled ${input.selector} into view`);
      },
    });

    pi.registerTool({
      name: "page_inner_text",
      label: "Element text",
      description: "Mirrors Playwright locator(selector).innerText(): returns the visible text of the first match.",
      parameters: schema({ selector: { type: "string", description: "CSS selector." }, tab: TAB_PARAM, frame: FRAME_PARAM }, ["selector"]),
      async execute(_id, input: ToolInput & { selector: string }) {
        const target = await resolveTarget(host, input);
        return text(await locator(target, input.selector).first().innerText());
      },
    });

    pi.registerTool({
      name: "page_read",
      label: "Page read",
      description: "Mirrors locator(selector).innerText() with selector defaulting to \"body\": returns the visible text of the page or of one container (pass `selector` for a list, a panel or a frame), trimmed to maxChars, so you can read the content.",
      parameters: schema({ selector: { type: "string", description: "Container to read. Defaults to the whole page." }, maxChars: { type: "number", description: "Defaults to 8000." }, tab: TAB_PARAM, frame: FRAME_PARAM }),
      async execute(_id, input: ToolInput & { selector?: string; maxChars?: number }) {
        const target = await resolveTarget(host, input);
        const limit = input.maxChars ?? 8000;
        const body = (await locator(target, input.selector ?? "body").first().innerText()).trim();
        return text(body.length > limit ? `${body.slice(0, limit)}\n… [truncated, ${body.length - limit} more chars]` : body);
      },
    });

    pi.registerTool({
      name: "page_markdown",
      label: "Page markdown",
      description: "Returns the page as markdown (headings, lists, links, code blocks, tables), trimmed to maxChars. On supported sites it starts with site-specific content, e.g. a bilibili video's subtitles. Prefer it over page_read when you need structure or subtitles.",
      parameters: schema({ maxChars: { type: "number", description: "Defaults to 20000." }, tab: TAB_PARAM }),
      async execute(_id, input: ToolInput & { maxChars?: number }) {
        const { page } = await resolveTarget(host, input);
        const context = await extractPageContext(page, input.maxChars !== undefined ? { maxChars: input.maxChars } : {});
        return text(`${context.title}\n${context.url}\n\n${context.markdown}`);
      },
    });

    pi.registerTool({
      name: "page_wait_for",
      label: "Wait for",
      description: "Mirrors Playwright locator(selector).waitFor({ state }): waits until the element is in the given state.",
      parameters: schema(
        {
          selector: { type: "string", description: "CSS selector." },
          state: { type: "string", enum: ["visible", "hidden", "attached", "detached"], description: "Defaults to visible." },
          tab: TAB_PARAM,
          frame: FRAME_PARAM,
        },
        ["selector"],
      ),
      async execute(_id, input: ToolInput & { selector: string; state?: "visible" | "hidden" | "attached" | "detached" }) {
        const target = await resolveTarget(host, input);
        await locator(target, input.selector).first().waitFor({ state: input.state ?? "visible" });
        return text(`${input.selector} is ${input.state ?? "visible"}`);
      },
    });

    pi.registerTool({
      name: "page_screenshot",
      label: "Screenshot",
      description: "Mirrors Playwright page.screenshot(): returns a PNG of the tab's viewport for you to look at. Use it when the content is drawn on a canvas (terminals, charts) and cannot be read as text.",
      parameters: schema({ tab: TAB_PARAM }),
      async execute(_id, input: ToolInput) {
        const { page } = await resolveTarget(host, input);
        const png = await page.screenshot({ type: "png" });
        return { content: [{ type: "image", data: png.toString("base64"), mimeType: "image/png" }], details: {} };
      },
    });

    pi.registerTool({
      name: "page_evaluate",
      label: "Evaluate",
      description: "Mirrors Playwright page.evaluate(expression): runs a JavaScript expression in the top document and returns its JSON-serialisable result. Escape hatch for anything the other page_* tools do not cover.",
      parameters: schema({ expression: { type: "string", description: "A JavaScript expression evaluated in the page." }, tab: TAB_PARAM }, ["expression"]),
      async execute(_id, input: ToolInput & { expression: string }) {
        const { page } = await resolveTarget(host, input);
        const result = await page.evaluate(input.expression);
        return text(JSON.stringify(result ?? null));
      },
    });
  };
}

const EXTENSION_ISOLATION_ERROR = "Chrome extension pages are isolated from Agent tools";

function assertAgentPageUrl(url: string): void {
  if (URL.parse(url)?.protocol === "chrome-extension:") throw new Error(EXTENSION_ISOLATION_ERROR);
}
