// Browser access layer. The agent core only sees this module; Playwright stays behind it.

import { chromium, type Browser, type CDPSession, type FrameLocator, type Locator, type Page } from "playwright";

// Re-exported so the agent core can type its tools without importing Playwright itself.
export type { FrameLocator, Locator, Page };

// Page context extraction (generic DOM -> markdown plus per-site recipes) for inlining into prompts.
export { extractPageContext, siteRecipeFor, SITE_RECIPES, DEFAULT_MAX_CHARS, RECIPE_MAX_LINES } from "./page-context.js";
export type { PageContext, SiteRecipe } from "./page-context.js";

/** A tab as the shell sees it. `targetId` is the CDP target id of the tab's WebContents. */
export interface TabInfo {
  id: string;
  targetId: string;
  url: string;
  title: string;
}

export interface ConnectOptions {
  /** Port of the shell's remote debugging endpoint (loopback only). */
  debuggingPort: number;
}

export class BrowserAdapter {
  private readonly pagesByTargetId = new Map<string, Page>();
  private readonly focusSessions = new Map<Page, CDPSession>();
  private tabsById = new Map<string, TabInfo>();
  private activeTabId: string | null = null;

  private constructor(private readonly browser: Browser) {}

  /** Connects to the shell over CDP and indexes every existing page by target id. */
  static async connect({ debuggingPort }: ConnectOptions): Promise<BrowserAdapter> {
    // noDefaults: every page of the shell shares the default context, so Playwright's media emulation
    // (prefers-color-scheme: light, reduced motion, forced colors) would otherwise restyle the shell UI
    // and every tab as soon as the agent connects.
    const browser = await chromium.connectOverCDP({ endpointURL: `http://127.0.0.1:${debuggingPort}`, noDefaults: true });
    const adapter = new BrowserAdapter(browser);
    for (const context of browser.contexts()) context.on("page", (page) => void adapter.keepFocusable(page));
    await adapter.reindex();
    return adapter;
  }

  /** Replaces the tab registry with the shell's current view of its tabs. */
  setTabs(tabs: readonly TabInfo[], activeTabId: string | null): void {
    this.tabsById = new Map(tabs.map((tab) => [tab.id, tab]));
    this.activeTabId = activeTabId;
  }

  tabs(): TabInfo[] {
    return [...this.tabsById.values()];
  }

  activeTab(): TabInfo | null {
    const id = this.activeTabId ?? [...this.tabsById.keys()][0];
    return (id && this.tabsById.get(id)) || null;
  }

  /** Resolves a shell tab to the Playwright page behind it, re-indexing once if it is unknown. */
  async pageFor(tabId: string): Promise<Page | null> {
    const tab = this.tabsById.get(tabId);
    if (!tab) return null;
    const known = this.pagesByTargetId.get(tab.targetId);
    if (known) return known;
    await this.reindex();
    return this.pagesByTargetId.get(tab.targetId) ?? null;
  }

  /** noDefaults also skips Playwright's focus emulation, which background tabs need for the rAF-driven
   * actionability checks behind click/fill. The override lives on this session for the page's life. */
  private async keepFocusable(page: Page): Promise<void> {
    if (this.focusSessions.has(page)) return;
    const session = await page.context().newCDPSession(page);
    this.focusSessions.set(page, session);
    page.on("close", () => {
      this.focusSessions.delete(page);
      void session.detach().catch(() => {});
    });
    await session.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  }

  /** Rebuilds the target id -> Page index from the browser's current pages. */
  async reindex(): Promise<void> {
    this.pagesByTargetId.clear();
    for (const context of this.browser.contexts()) {
      for (const page of context.pages()) {
        await this.keepFocusable(page);
        const session = await context.newCDPSession(page);
        const { targetInfo } = await session.send("Target.getTargetInfo");
        await session.detach();
        this.pagesByTargetId.set(targetInfo.targetId, page);
      }
    }
  }

  /** Drops the connection. The shell keeps running. */
  async close(): Promise<void> {
    await this.browser.close().catch(() => {});
  }
}
