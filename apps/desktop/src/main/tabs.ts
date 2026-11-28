// Tab management for the shell: one WebContentsView per tab, stacked in the window's content view.
// The agent process identifies tabs by CDP target id, so each tab records its target id at creation.

import { WebContentsView, type Rectangle, type View, type WebContents } from "electron";
import type { TabInfo } from "@oab/agent-core";
import type { TabSummary } from "../shared/ipc";

interface Tab {
  id: string;
  view: WebContentsView;
  targetId: string;
}

/** Where the page views go: the area left of the sidebar, below the top strip. */
export type ContentBounds = () => Rectangle;

export interface TabManagerOptions {
  contentView: View;
  bounds: ContentBounds;
  /** Session partition for every tab. Without a `persist:` prefix it is in-memory only. */
  partition: string;
}

export class TabManager {
  private readonly tabs = new Map<string, Tab>();
  private activeId: string | null = null;
  private seq = 0;
  private readonly listeners = new Set<() => void>();
  private hidden = false;

  constructor(private readonly options: TabManagerOptions) {}

  async create(url: string): Promise<TabSummary> {
    const id = `tab-${++this.seq}`;
    const view = new WebContentsView({ webPreferences: { partition: this.options.partition } });
    this.options.contentView.addChildView(view);
    view.setBounds(this.options.bounds());
    void view.webContents.loadURL(url);
    const tab: Tab = { id, view, targetId: await targetIdOf(view.webContents) };
    this.tabs.set(id, tab);
    view.webContents.on("page-title-updated", () => this.notify());
    view.webContents.on("did-navigate", () => this.notify());
    view.webContents.on("did-navigate-in-page", () => this.notify());
    view.webContents.on("did-finish-load", () => this.notify());
    view.webContents.on("destroyed", () => {
      this.tabs.delete(id);
      if (this.activeId === id) this.activate(this.tabs.keys().next().value ?? null);
      this.notify();
    });
    this.activate(id);
    return this.summary(tab);
  }

  activate(id: string | null): void {
    this.activeId = id;
    for (const [tabId, tab] of this.tabs) tab.view.setVisible(!this.hidden && tabId === id);
    this.notify();
  }

  close(id: string): void {
    this.tabs.get(id)?.view.webContents.close();
  }

  private activeTab(): Tab | undefined {
    return (this.activeId && this.tabs.get(this.activeId)) || undefined;
  }

  /** Navigation actions on the active tab. */
  navigate(input: string): void {
    const url = normalizeAddressInput(input);
    void this.activeTab()?.view.webContents.loadURL(url);
  }
  back(): void {
    this.activeTab()?.view.webContents.navigationHistory.goBack();
  }
  forward(): void {
    this.activeTab()?.view.webContents.navigationHistory.goForward();
  }
  reload(): void {
    this.activeTab()?.view.webContents.reload();
  }

  list(): TabSummary[] {
    return [...this.tabs.values()].map((tab) => this.summary(tab));
  }

  /** Tabs as the agent process sees them (with CDP target ids). */
  listForAgent(): TabInfo[] {
    return [...this.tabs.values()].map((tab) => ({ id: tab.id, targetId: tab.targetId, url: tab.view.webContents.getURL(), title: tab.view.webContents.getTitle() }));
  }

  activeTabId(): string | null {
    return this.activeId;
  }

  /** Re-lays out every page view; call on window resize. */
  layout(): void {
    const bounds = this.options.bounds();
    for (const tab of this.tabs.values()) tab.view.setBounds(bounds);
  }

  /** Shows or hides the page area (hidden while the settings page covers it). */
  setHidden(hidden: boolean): void {
    this.hidden = hidden;
    for (const [tabId, tab] of this.tabs) tab.view.setVisible(!hidden && tabId === this.activeId);
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private summary(tab: Tab): TabSummary {
    const { webContents } = tab.view;
    const history = webContents.navigationHistory;
    return {
      id: tab.id,
      url: webContents.getURL(),
      title: webContents.getTitle(),
      active: tab.id === this.activeId,
      canGoBack: history.canGoBack(),
      canGoForward: history.canGoForward(),
    };
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}

/** Turns address-bar input into a URL: URLs are kept (scheme added if missing), anything else becomes a Bing search. */
export function normalizeAddressInput(input: string): string {
  const text = input.trim();
  if (!text) return HOME_URL;
  if (/^[a-z][a-z0-9+.-]*:/i.test(text)) return text;
  if (/\s/.test(text) || !/^[^\s/]+\.[^\s/]+/.test(text)) return `${SEARCH_URL}${encodeURIComponent(text)}`;
  return `https://${text}`;
}

export const HOME_URL = "https://www.bing.com";
const SEARCH_URL = "https://www.bing.com/search?q=";

// Identity only: a short-lived debugger session yields the CDP target id of this WebContents.
async function targetIdOf(webContents: WebContents): Promise<string> {
  const dbg = webContents.debugger;
  dbg.attach("1.3");
  try {
    const { targetInfo } = await dbg.sendCommand("Target.getTargetInfo");
    return targetInfo.targetId;
  } finally {
    dbg.detach();
  }
}
