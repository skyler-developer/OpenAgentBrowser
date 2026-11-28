// Browser access layer. The agent core only sees this module; Playwright stays behind it.

import { chromium, type Browser, type FrameLocator, type Locator, type Page } from "playwright";

// Re-exported so the agent core can type its tools without importing Playwright itself.
export type { FrameLocator, Locator, Page };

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
  private tabsById = new Map<string, TabInfo>();
  private activeTabId: string | null = null;

  private constructor(private readonly browser: Browser) {}

  /** Connects to the shell over CDP and indexes every existing page by target id. */
  static async connect({ debuggingPort }: ConnectOptions): Promise<BrowserAdapter> {
    const browser = await chromium.connectOverCDP({ endpointURL: `http://127.0.0.1:${debuggingPort}` });
    const adapter = new BrowserAdapter(browser);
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

  /** Rebuilds the target id -> Page index from the browser's current pages. */
  async reindex(): Promise<void> {
    this.pagesByTargetId.clear();
    for (const context of this.browser.contexts()) {
      for (const page of context.pages()) {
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
