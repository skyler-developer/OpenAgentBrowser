// Tab management for the shell: one WebContentsView per tab, stacked in the window's content view.
// The agent process identifies tabs by CDP target id, so each tab records its target id at creation.

import { WebContentsView, type Rectangle, type View, type WebContents } from "electron";
import type { TabSummary } from "../shared/ipc";

interface Tab {
  id: string;
  view: WebContentsView;
  targetId: string;
}

/** Where the page views go, below the renderer's tab strip. */
export type ContentBounds = () => Rectangle;

export class TabManager {
  private readonly tabs = new Map<string, Tab>();
  private activeId: string | null = null;
  private seq = 0;
  private readonly listeners = new Set<(tabs: TabSummary[]) => void>();

  constructor(
    private readonly contentView: View,
    private readonly bounds: ContentBounds,
  ) {}

  async create(url: string): Promise<TabSummary> {
    const id = `tab-${++this.seq}`;
    const view = new WebContentsView();
    this.contentView.addChildView(view);
    view.setBounds(this.bounds());
    view.webContents.loadURL(url);
    const tab: Tab = { id, view, targetId: await targetIdOf(view.webContents) };
    this.tabs.set(id, tab);
    view.webContents.on("page-title-updated", () => this.notify());
    view.webContents.on("did-navigate", () => this.notify());
    view.webContents.on("did-navigate-in-page", () => this.notify());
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
    for (const [tabId, tab] of this.tabs) tab.view.setVisible(tabId === id);
    this.notify();
  }

  close(id: string): void {
    this.tabs.get(id)?.view.webContents.close();
  }

  list(): TabSummary[] {
    return [...this.tabs.values()].map((tab) => this.summary(tab));
  }

  /** Re-lays out every page view; call on window resize. */
  layout(): void {
    const bounds = this.bounds();
    for (const tab of this.tabs.values()) tab.view.setBounds(bounds);
  }

  onChange(listener: (tabs: TabSummary[]) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private summary(tab: Tab): TabSummary {
    return {
      id: tab.id,
      url: tab.view.webContents.getURL(),
      title: tab.view.webContents.getTitle(),
      active: tab.id === this.activeId,
    };
  }

  private notify(): void {
    const summary = this.list();
    for (const listener of this.listeners) listener(summary);
  }
}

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
