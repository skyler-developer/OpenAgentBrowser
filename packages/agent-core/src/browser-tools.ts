// Browser tools as a pi extension: a thin mirror of Playwright's `page` API.
// Names and parameters follow Playwright so the model's existing Playwright knowledge transfers
// (`page.goto` -> page_goto, `locator.fill` -> page_fill, ...). Everything goes through the
// BrowserAdapter; this module never imports Playwright.

import type { BrowserAdapter, TabInfo } from "@oab/browser-adapter";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";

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

/** Registers the browser tools. Tools: list_tabs, page_goto, page_click, page_fill, page_inner_text,
 * page_screenshot, page_wait_for, page_evaluate. */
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

export type { TabInfo };
