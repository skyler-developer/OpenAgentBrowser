// Shell main process. Each window owns its tabs and one agent process; settings and task history are
// global. Remote debugging is turned on for loopback only so the agent processes can drive tabs over CDP.

import { BrowserWindow, Menu, app, clipboard, dialog, ipcMain, nativeTheme, safeStorage, session, shell } from "electron";
import http from "node:http";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import type { AgentMode, AgentSettings } from "@oab/agent-core";
import {
  IPC,
  LAYOUT,
  type AgentState,
  type AppSettingsView,
  type LayoutState,
  type OmniboxSuggestion,
  type PermissionDecision,
  type PermissionKind,
  type TabSummary,
} from "../shared/ipc";
import { AgentProcess } from "./agent";
import { ENGINE_LABEL, engineSearchUrl, resolveInput } from "./address";
import { BookmarkStore } from "./bookmarks";
import { DownloadManager } from "./downloads";
import { HistoryStore } from "./history-store";
import { SettingsStore, loadDevEnv, type AppSettings } from "./settings";
import { HOME_URL, TabManager, type PageContextMenu } from "./tabs";
import { TaskStore } from "./task-store";
import { buildAppMenu } from "./menu";
import { NetworkLog } from "./network-log";
import { fetchSuggestions } from "./search";
import { ZoomStore } from "./zoom-store";

/** The persistent partition keeps logins across launches (ADR 0007). */
const MAIN_PARTITION = "persist:oab-main";

function freeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = http.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

interface Shell {
  win: BrowserWindow;
  tabs: TabManager;
  agent: AgentProcess;
  /** Rail collapse is per-window state, mirrored to the renderer. */
  railCollapsed: boolean;
  /** Agent sidebar visibility (A6); toggled by Cmd-\ or the View menu. */
  panelVisible: boolean;
}

export class ShellApp {
  private readonly shells = new Map<number, Shell>();
  private readonly settingsStore: SettingsStore;
  private readonly tasks: TaskStore;
  private readonly history: HistoryStore;
  private readonly bookmarks: BookmarkStore;
  private readonly downloads = new DownloadManager();
  private readonly zoom: ZoomStore;
  private settings!: AppSettings;
  private pageHidden = false;
  /** Prevents the quit dialog from re-triggering once the user already confirmed. */
  private quitConfirmed = false;
  /** Sessions that already have download/permission handlers attached. */
  private readonly attachedSessions = new WeakSet<Electron.Session>();
  /** "allow-always"/"deny" decisions per origin+permission (session lifetime; Chrome persists theirs). */
  private readonly permissionDecisions = new Map<string, PermissionDecision>();
  private nextPermissionId = 1;
  /** Debounces panel-width persistence: a drag sends a width every frame. */
  private panelWidthSaveTimer: NodeJS.Timeout | null = null;
  private readonly pendingPermissions = new Map<number, { webContentsId: number; origin: string; permission: PermissionKind; callback: (granted: boolean) => void }>();
  /** Distinguishes the network log directories of successive windows (tab ids restart at tab-1 in each). */
  private windowSeq = 0;

  constructor(
    private readonly debuggingPort: number,
    private readonly userData: string,
  ) {
    this.settingsStore = new SettingsStore(userData);
    this.tasks = new TaskStore(userData);
    this.history = new HistoryStore(userData);
    this.bookmarks = new BookmarkStore(userData);
    this.zoom = new ZoomStore(userData);
  }

  get agentDir(): string {
    return join(this.userData, "agent");
  }

  /** Settings as the agent process needs them, read fresh every time. */
  async agentSettings(): Promise<AgentSettings> {
    const apiKey = await this.settingsStore.loadApiKey();
    return {
      provider: this.settings.provider,
      apiKey: apiKey ?? "",
      workspaceDir: this.settings.workspaceDir,
      blockedSites: this.settings.blockedSites,
    };
  }

  async start(): Promise<void> {
    this.settings = this.settingsStore.load();
    // Network logs die with their tabs; whatever is on disk is from a crashed or killed previous run.
    await NetworkLog.purge(this.userData);
    this.registerIpc();
    this.rebuildMenu();
    nativeTheme.themeSource = "system";
    this.registerQuitGuard();
    // Downloads and permission prompts are per-session (main profile plus every temporary window).
    app.on("session-created", (created) => this.attachSession(created));
    this.downloads.onChange(() => {
      for (const shell of this.shells.values()) shell.win.webContents.send(IPC.DOWNLOADS_CHANGED, this.downloads.list());
    });
    this.bookmarks.onChange(() => {
      for (const shell of this.shells.values()) shell.win.webContents.send(IPC.BOOKMARKS_CHANGED, this.bookmarks.list());
    });
    await this.openWindow({ partition: MAIN_PARTITION });
  }

  /** Wires download tracking and the custom permission prompts onto one session. */
  private attachSession(target: Electron.Session): void {
    if (this.attachedSessions.has(target)) return;
    this.attachedSessions.add(target);
    this.downloads.attach(target);
    target.setPermissionRequestHandler((webContents, permission, callback) => {
      this.requestPermission(webContents.id, permission, callback);
    });
    target.setPermissionCheckHandler((webContents, permission) => {
      if (!webContents) return false;
      const kind = permissionKindOf(permission);
      if (!kind) return false;
      const key = `${originOf(webContents.getURL())}|${kind}`;
      return this.permissionDecisions.get(key) === "allow-always";
    });
  }

  /** E4: turns a Chromium permission request into a renderer dialog in the owning window. */
  private requestPermission(webContentsId: number, permission: string, callback: (granted: boolean) => void): void {
    const shellRecord = [...this.shells.values()].find((s) => s.tabs.findByWebContentsId(webContentsId));
    const kind = permissionKindOf(permission);
    if (!shellRecord || !kind) {
      callback(false);
      return;
    }
    const entry = shellRecord.tabs.findByWebContentsId(webContentsId);
    const tab = entry ? shellRecord.tabs.tab(entry) : undefined;
    const origin = originOf(tab?.view.webContents.getURL() ?? "");
    const key = `${origin}|${kind}`;
    const stored = this.permissionDecisions.get(key);
    if (stored === "allow-always") {
      callback(true);
      return;
    }
    if (stored === "deny") {
      callback(false);
      return;
    }
    const id = this.nextPermissionId++;
    this.pendingPermissions.set(id, { webContentsId, origin, permission: kind, callback });
    shellRecord.win.webContents.send(IPC.PERMISSION_REQUEST, { id, origin, kind, label: PERMISSION_LABELS[kind] });
  }

  /** With Warn Before Quitting on, Cmd-Q asks for confirmation first (C11; dialog instead of
   * Chrome's press-and-hold, which Electron cannot reproduce). */
  private registerQuitGuard(): void {
    app.on("before-quit", (event) => {
      if (this.quitConfirmed || !this.settings.warnBeforeQuit) return;
      event.preventDefault();
      void dialog
        .showMessageBox({
          type: "question",
          buttons: ["取消", "退出"],
          defaultId: 1,
          cancelId: 0,
          message: "退出 OpenAgentBrowser？",
          detail: "所有窗口和进行中的任务都会关闭。",
        })
        .then(({ response }) => {
          if (response === 1) {
            this.quitConfirmed = true;
            app.quit();
          }
        });
    });
  }

  /** Content bounds: right of the tab rail, left of the sidebar, below the top bar. */
  private contentBounds(shell: Shell): Electron.Rectangle {
    const { width, height } = shell.win.getContentBounds();
    const vertical = this.settings.tabLayout === "vertical";
    const rail = vertical ? (shell.railCollapsed ? LAYOUT.railCollapsedWidth : LAYOUT.railWidth) : 0;
    const sidebar = shell.panelVisible ? this.settings.panelWidth : 0;
    const header = this.headerHeight();
    return {
      x: rail,
      y: header + this.bookmarksBand(),
      width: Math.max(0, width - rail - sidebar),
      height: Math.max(0, height - header - this.bookmarksBand()),
    };
  }

  /** Height of the rows above the page area: the omnibox row, plus the horizontal tab strip. */
  private headerHeight(): number {
    return this.settings.tabLayout === "vertical" ? LAYOUT.stripHeight : LAYOUT.tabStripHeight + LAYOUT.stripHeight;
  }

  private layoutState(shell: Shell): LayoutState {
    return {
      tabLayout: this.settings.tabLayout,
      railCollapsed: shell.railCollapsed,
      showFullUrls: this.settings.alwaysShowFullUrls,
      showBookmarksBar: this.settings.showBookmarksBar,
      panelVisible: shell.panelVisible,
      panelWidth: this.settings.panelWidth,
    };
  }

  /** Height of the bookmarks bar band (matrix H5); page views start below it when shown. */
  private bookmarksBand(): number {
    return this.settings.showBookmarksBar ? 32 : 0;
  }

  private async openWindow(options: { partition: string }): Promise<Shell> {
    // The main partition's session may exist before start() registered session-created; attach here too.
    this.attachSession(session.fromPartition(options.partition));
    const win = new BrowserWindow({
      width: 1400,
      height: 900,
      title: "OpenAgentBrowser",
      // hiddenInset keeps the traffic lights while letting the top bar run underneath them (C12).
      titleBarStyle: "hiddenInset",
      trafficLightPosition: { x: 12, y: 14 },
      vibrancy: "sidebar",
      backgroundColor: nativeTheme.shouldUseDarkColors ? "#1f1f23" : "#f4f4f5",
      webPreferences: { preload: join(import.meta.dirname, "../preload/index.js"), sandbox: true },
    });
    const temporary = !options.partition.startsWith("persist:");
    win.setTitle(temporary ? "OpenAgentBrowser — 临时窗口" : "OpenAgentBrowser");
    const shellRecord: Shell = { win, tabs: null as unknown as TabManager, agent: null as unknown as AgentProcess, railCollapsed: false, panelVisible: true };
    const networkLog = new NetworkLog(join(this.userData, "network", `w-${++this.windowSeq}`));
    const tabs = new TabManager({
      contentView: win.contentView,
      partition: options.partition,
      bounds: () => this.contentBounds(shellRecord),
      engine: () => this.settings.searchEngine,
      onVisit: (url, title) => this.history.record(url, title),
      onContextMenu: (tabId, payload) => this.showPageContextMenu(shellRecord, tabId, payload),
      zoomLevel: (host) => this.zoom.get(host),
      onZoomChange: (host, level) => this.zoom.set(host, level),
      onFindResult: (result) => win.webContents.send(IPC.TABS_FIND_RESULT, result),
      networkLog,
    });
    shellRecord.tabs = tabs;
    win.on("resize", () => tabs.layout());
    // Keep the window title ours; the renderer document title would otherwise overwrite it.
    win.webContents.on("page-title-updated", (event) => event.preventDefault());
    const agent = new AgentProcess({
      debuggingPort: this.debuggingPort,
      agentDir: this.agentDir,
      networkDir: networkLog.root,
      settings: () => this.agentSettings(),
      tabs,
      tasks: this.tasks,
      onEvent: (_taskId, event) => win.webContents.send(IPC.AGENT_EVENT, event),
      onState: (state: AgentState) => win.webContents.send(IPC.AGENT_STATE_CHANGED, state),
      onMode: (mode: AgentMode) => win.webContents.send(IPC.AGENT_MODE_CHANGED, mode),
    });
    agent.setMode(this.settings.defaultMode);
    shellRecord.agent = agent;
    this.shells.set(win.webContents.id, shellRecord);
    win.on("closed", () => {
      agent.kill();
      this.shells.delete(win.webContents.id);
    });

    tabs.onChange(() => win.webContents.send(IPC.TABS_CHANGED, tabs.list() satisfies TabSummary[]));
    const rendererUrl = process.env.ELECTRON_RENDERER_URL;
    if (rendererUrl) await win.loadURL(rendererUrl);
    else await win.loadFile(join(import.meta.dirname, "../renderer/index.html"));
    await tabs.create(HOME_URL);
    if (this.pageHidden) tabs.setHidden(true);
    return shellRecord;
  }

  private shellFor(senderId: number): Shell {
    const found = this.shells.get(senderId);
    if (!found) throw new Error("unknown window");
    return found;
  }

  /** The native tab context menu (C3), at the mouse position, acting on one tab. */
  private popupTabMenu(shell: Shell, id: string): void {
    const tab = shell.tabs.tab(id);
    if (!tab) return;
    const url = shell.tabs.tab(id)!.view.webContents.getURL();
    const host = hostOf(url);
    const muted = shell.tabs.isSiteMuted(host);
    const index = shell.tabs.indexOf(id);
    const last = index === shell.tabs.count() - 1;
    const menu = Menu.buildFromTemplate([
      { label: "New Tab to the Right", accelerator: "CmdOrCtrl+T", click: () => void shell.tabs.create(HOME_URL, { atIndex: index + 1 }) },
      { label: "Reload", accelerator: "CmdOrCtrl+R", click: () => shell.tabs.reloadTab(id) },
      { type: "separator" },
      { label: "Duplicate", click: () => void shell.tabs.duplicate(id) },
      { label: tab.pinned ? "Unpin Tab" : "Pin Tab", click: () => shell.tabs.togglePin(id) },
      { label: muted ? "Unmute Site" : "Mute Site", enabled: tab.audible || muted, click: () => shell.tabs.toggleMuteSite(id) },
      { label: "Move Tab to New Window", click: () => void this.moveTabToNewWindow(shell, id) },
      { type: "separator" },
      { label: "Copy Link", enabled: url.startsWith("http"), click: () => clipboard.writeText(url) },
      { type: "separator" },
      { label: "Close Tab", accelerator: "CmdOrCtrl+W", click: () => shell.tabs.close(id) },
      { label: "Close Other Tabs", enabled: shell.tabs.count() > 1, click: () => shell.tabs.closeOthers(id) },
      { label: this.settings.tabLayout === "vertical" ? "Close Tabs Below" : "Close Tabs to the Right", enabled: !last, click: () => shell.tabs.closeTabsBelow(id) },
    ]);
    menu.popup({ window: shell.win });
  }

  /** Drag-out-to-new-window (C6, rail part): move one tab into a fresh window. */
  private async moveTabToNewWindow(shell: Shell, id: string): Promise<void> {
    const tab = shell.tabs.tab(id);
    if (!tab) return;
    const url = tab.view.webContents.getURL();
    shell.tabs.detach(id);
    const target = await this.openWindow({ partition: MAIN_PARTITION });
    // The new window starts with a home tab; replace it with the moved tab's URL.
    void target.tabs.navigate(url);
  }

  /** E1: Chrome's page context menu variants from the click context. */
  private showPageContextMenu(shell: Shell, tabId: string, payload: PageContextMenu): void {
    const tab = shell.tabs.tab(tabId);
    if (!tab) return;
    const wc = tab.view.webContents;
    const engine = this.settings.searchEngine;
    const isImage = payload.mediaType === "image" && payload.srcURL.length > 0;
    const hasLink = payload.linkURL.length > 0;
    const hasSelection = payload.selectionText.trim().length > 0;
    const items: Electron.MenuItemConstructorOptions[] = [];

    if (payload.isEditable) {
      items.push(
        { label: "Undo", enabled: payload.canUndo, click: () => wc.undo() },
        { label: "Redo", enabled: payload.canRedo, click: () => wc.redo() },
        { type: "separator" },
        { label: "Cut", enabled: payload.canCut, click: () => wc.cut() },
        { label: "Copy", enabled: payload.canCopy, click: () => wc.copy() },
        { label: "Paste", enabled: payload.canPaste, click: () => wc.paste() },
        { label: "Select All", click: () => wc.selectAll() },
        { type: "separator" },
      );
    } else if (hasSelection) {
      items.push(
        { label: "Copy", click: () => wc.copy() },
        { label: `Search ${ENGINE_LABEL[engine]} for "${truncate(payload.selectionText)}"`, click: () => void wc.loadURL(engineSearchUrl(engine, payload.selectionText)) },
        { type: "separator" },
      );
    }

    if (hasLink) {
      items.push(
        { label: "Open Link in New Tab", click: () => void shell.tabs.create(payload.linkURL, { atIndex: shell.tabs.indexOf(tabId) + 1 }) },
        { label: "Open Link in New Window", click: () => void this.openWindowWithUrl(payload.linkURL) },
        { label: "Copy Link Address", click: () => void clipboard.writeText(payload.linkURL) },
        { type: "separator" },
      );
    }

    if (isImage) {
      items.push(
        { label: "Open Image in New Tab", click: () => void shell.tabs.create(payload.srcURL, { atIndex: shell.tabs.indexOf(tabId) + 1 }) },
        { label: "Save Image to Downloads", click: () => wc.downloadURL(payload.srcURL) },
        { label: "Copy Image", click: () => wc.copyImageAt(0, 0) },
        { label: "Copy Image Address", click: () => void clipboard.writeText(payload.srcURL) },
        { type: "separator" },
      );
    }

    items.push(
      { label: "Back", enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() },
      { label: "Forward", enabled: wc.navigationHistory.canGoForward(), click: () => wc.navigationHistory.goForward() },
      { label: "Reload", click: () => wc.reload() },
      { type: "separator" },
      { label: "Print…", click: () => wc.print({}) },
    );
    Menu.buildFromTemplate(items).popup({ window: shell.win });
  }

  private async openWindowWithUrl(url: string): Promise<void> {
    const target = await this.openWindow({ partition: MAIN_PARTITION });
    void target.tabs.navigateUrl(url);
  }

  /** H6: open/show a finished download, or pause/resume/cancel a live one. */
  private downloadAction(id: number, action: string): void {
    const row = this.downloads.list().find((entry) => entry.id === id);
    if (!row) return;
    if (action === "open") {
      void shell.openPath(row.savePath);
      return;
    }
    if (action === "show") {
      shell.showItemInFolder(row.savePath);
      return;
    }
    this.downloads.control(id, action as "pause" | "resume" | "cancel");
  }

  private async settingsView(): Promise<AppSettingsView> {
    return {
      provider: this.settings.provider,
      defaultMode: this.settings.defaultMode,
      workspaceDir: this.settings.workspaceDir,
      blockedSites: this.settings.blockedSites,
      warnBeforeQuit: this.settings.warnBeforeQuit,
      searchEngine: this.settings.searchEngine,
      alwaysShowFullUrls: this.settings.alwaysShowFullUrls,
      tabLayout: this.settings.tabLayout,
      hasApiKey: (await this.settingsStore.loadApiKey()) !== null,
      keyStorageAvailable: await safeStorage.isAsyncEncryptionAvailable(),
    };
  }

  /** Omnibox dropdown rows (D4): history matches, answered instantly without network. */
  private omniboxSuggest(query: string): OmniboxSuggestion[] {
    const text = query.trim();
    if (!text) return [];
    return this.history.search(text, 5).map((entry) => ({
      kind: "history",
      text: entry.title || entry.url,
      url: entry.url,
      id: entry.id,
    }));
  }

  /** The search engine's suggestions for the same input; URL-like input gets none (Chrome behavior). */
  private async omniboxSearchSuggest(query: string): Promise<OmniboxSuggestion[]> {
    const text = query.trim();
    if (!text) return [];
    if (resolveInput(text, this.settings.searchEngine).kind === "url") return [];
    return (await fetchSuggestions(text, this.settings.searchEngine)).map((s) => ({ kind: "suggest", text: s }));
  }

  /** The omnibox right-click menu (D5): act on the clipboard, Chrome-style. */
  private async popupOmniboxMenu(shell: Shell): Promise<void> {
    const text = (await clipboard.readText()).trim();
    const resolved = text ? resolveInput(text, this.settings.searchEngine) : null;
    const menu = Menu.buildFromTemplate([
      {
        label: resolved ? `Paste and Go to ${resolved.url}` : "Paste and Go",
        enabled: resolved?.kind === "url",
        click: () => resolved && shell.tabs.navigateUrl(resolved.url),
      },
      {
        label: text ? `Paste and Search for "${text.length > 32 ? `${text.slice(0, 32)}…` : text}"` : "Paste and Search",
        enabled: resolved?.kind === "search",
        click: () => resolved && shell.tabs.navigateUrl(resolved.url),
      },
    ]);
    menu.popup({ window: shell.win });
  }

  /** The reload button's menu (D6). */
  private popupReloadMenu(shell: Shell): void {
    const menu = Menu.buildFromTemplate([
      { label: "Normal Reload", click: () => shell.tabs.reload() },
      { label: "Hard Reload", click: () => shell.tabs.hardReload() },
      { label: "Empty Cache and Hard Reload", click: () => shell.tabs.emptyCacheHardReload() },
    ]);
    menu.popup({ window: shell.win });
  }

  private registerIpc(): void {
    // Per-window handlers resolve the window from the sender.
    const perWindow = <T>(fn: (shell: Shell, ...args: unknown[]) => T | Promise<T>) =>
      (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => fn(this.shellFor(event.sender.id), ...args);

    ipcMain.handle(IPC.TABS_LIST, perWindow((s) => s.tabs.list()));
    ipcMain.handle(IPC.TABS_CREATE, perWindow((s, url) => s.tabs.create(typeof url === "string" && url ? url : HOME_URL)));
    ipcMain.handle(IPC.TABS_ACTIVATE, perWindow((s, id) => s.tabs.activate(String(id))));
    ipcMain.handle(IPC.TABS_CLOSE, perWindow((s, id) => s.tabs.close(String(id))));
    ipcMain.handle(IPC.TABS_NAVIGATE, perWindow((s, input) => s.tabs.navigate(String(input))));
    ipcMain.handle(IPC.TABS_BACK, perWindow((s) => s.tabs.back()));
    ipcMain.handle(IPC.TABS_FORWARD, perWindow((s) => s.tabs.forward()));
    ipcMain.handle(IPC.TABS_RELOAD, perWindow((s) => s.tabs.reload()));
    ipcMain.handle(IPC.TABS_REOPEN_CLOSED, perWindow((s) => s.tabs.reopenClosedTab()));
    ipcMain.handle(IPC.TABS_DUPLICATE, perWindow((s, id) => s.tabs.duplicate(String(id))));
    ipcMain.handle(IPC.TABS_MOVE, perWindow((s, id, toIndex) => s.tabs.moveTab(String(id), Number(toIndex))));
    ipcMain.handle(IPC.TABS_TOGGLE_PIN, perWindow((s, id) => s.tabs.togglePin(String(id))));
    ipcMain.handle(IPC.TABS_TOGGLE_MUTE_SITE, perWindow((s, id) => s.tabs.toggleMuteSite(String(id))));
    ipcMain.handle(IPC.TABS_CLOSE_OTHERS, perWindow((s, id) => s.tabs.closeOthers(String(id))));
    ipcMain.handle(IPC.TABS_CLOSE_BELOW, perWindow((s, id) => s.tabs.closeTabsBelow(String(id))));
    ipcMain.handle(IPC.TABS_ZOOM_IN, perWindow((s) => s.tabs.zoomIn()));
    ipcMain.handle(IPC.TABS_ZOOM_OUT, perWindow((s) => s.tabs.zoomOut()));
    ipcMain.handle(IPC.TABS_ZOOM_RESET, perWindow((s) => s.tabs.zoomReset()));
    ipcMain.handle(IPC.OMNIBOX_SUGGEST, (_e, query: string) => this.omniboxSuggest(String(query)));
    ipcMain.handle(IPC.OMNIBOX_SEARCH_SUGGEST, (_e, query: string) => this.omniboxSearchSuggest(String(query)));
    ipcMain.handle(IPC.OMNIBOX_REMOVE_HISTORY, (_e, id: number) => this.history.remove(Number(id)));
    ipcMain.handle(IPC.SHELL_POPUP_OMNIBOX_MENU, perWindow((s) => this.popupOmniboxMenu(s)));
    ipcMain.handle(IPC.SHELL_POPUP_RELOAD_MENU, perWindow((s) => this.popupReloadMenu(s)));
    ipcMain.handle(IPC.TABS_FIND, perWindow((s, text, forward) => s.tabs.find(String(text), Boolean(forward))));
    ipcMain.handle(IPC.TABS_FIND_STOP, perWindow((s) => s.tabs.stopFind()));
    ipcMain.handle(IPC.BROWSER_HISTORY_LIST, () => this.history.list());
    ipcMain.handle(IPC.BROWSER_HISTORY_REMOVE, (_e, id: number) => this.history.remove(Number(id)));
    ipcMain.handle(IPC.BROWSER_HISTORY_CLEAR, () => this.history.clear());
    ipcMain.handle(IPC.BOOKMARKS_LIST, () => this.bookmarks.list());
    ipcMain.handle(IPC.BOOKMARKS_ADD, (_e, title: string, url: string, favicon: string | null) =>
      this.bookmarks.add(String(title), String(url), favicon ? String(favicon) : null),
    );
    ipcMain.handle(IPC.BOOKMARKS_REMOVE, (_e, id: number) => this.bookmarks.remove(Number(id)));
    ipcMain.handle(IPC.DOWNLOADS_LIST, () => this.downloads.list());
    ipcMain.handle(IPC.DOWNLOADS_ACTION, perWindow((_s, id, action) => this.downloadAction(Number(id), String(action))));
    ipcMain.handle(IPC.PERMISSION_RESPOND, (_e, id: number, decision: PermissionDecision) => {
      const pending = this.pendingPermissions.get(Number(id));
      if (!pending) return;
      this.pendingPermissions.delete(Number(id));
      if (decision !== "allow-once") this.permissionDecisions.set(`${pending.origin}|${pending.permission}`, decision);
      pending.callback(decision !== "deny");
    });
    ipcMain.handle(IPC.SHELL_SET_PAGE_HIDDEN, perWindow((s, hidden) => s.tabs.setHidden(Boolean(hidden))));

    ipcMain.handle(IPC.SHELL_POPUP_TAB_MENU, perWindow((s, id) => this.popupTabMenu(s, String(id))));
    ipcMain.handle(IPC.SHELL_GET_LAYOUT, perWindow((s) => this.layoutState(s)));
    ipcMain.handle(IPC.SHELL_SET_RAIL_COLLAPSED, perWindow((s, collapsed) => {
      s.railCollapsed = Boolean(collapsed);
      s.tabs.layout();
      s.win.webContents.send(IPC.SHELL_LAYOUT_CHANGED, this.layoutState(s));
    }));
    ipcMain.handle(IPC.SHELL_SET_PANEL_WIDTH, perWindow((s, width) => {
      const clamped = Math.max(280, Math.min(560, Math.round(Number(width))));
      this.settings.panelWidth = clamped;
      if (this.panelWidthSaveTimer) clearTimeout(this.panelWidthSaveTimer);
      this.panelWidthSaveTimer = setTimeout(() => this.settingsStore.save(this.settings), 300);
      s.tabs.layout();
      s.win.webContents.send(IPC.SHELL_LAYOUT_CHANGED, this.layoutState(s));
    }));
    ipcMain.handle(IPC.SHELL_TOGGLE_PANEL, perWindow((s) => {
      s.panelVisible = !s.panelVisible;
      s.tabs.layout();
      s.win.webContents.send(IPC.SHELL_LAYOUT_CHANGED, this.layoutState(s));
    }));

    ipcMain.handle(IPC.AGENT_STATE, perWindow((s) => s.agent.currentState()));
    ipcMain.handle(IPC.AGENT_MODE, perWindow((s) => s.agent.currentMode()));
    ipcMain.handle(IPC.AGENT_SET_MODE, perWindow((s, mode) => s.agent.setMode(mode as AgentMode)));
    ipcMain.handle(IPC.AGENT_RESET, perWindow((s) => s.agent.reset()));
    ipcMain.handle(IPC.AGENT_PROMPT, (event, text, resume) => {
      const resumeFile = typeof resume === "string" || resume === null ? resume : undefined;
      return this.shellFor(event.sender.id).agent.prompt(String(text), resumeFile);
    });
    ipcMain.handle(IPC.AGENT_CANCEL, perWindow((s) => s.agent.cancel()));
    ipcMain.handle(IPC.AGENT_REVEAL, perWindow((s, requested) => {
      const target = resolve(this.settings.workspaceDir, String(requested));
      const rel = relative(this.settings.workspaceDir, target);
      if (rel.startsWith("..") || isAbsolute(rel)) throw new Error("refusing to reveal a path outside the deliverables directory");
      shell.showItemInFolder(target);
    }));

    // The handler result crosses IPC, so only plain data may be returned (never the shell record).
    ipcMain.handle(IPC.SHELL_NEW_TEMP_WINDOW, async () => {
      await this.openWindow({ partition: `oab-temp-${Date.now().toString(36)}` });
    });

    ipcMain.handle(IPC.HISTORY_LIST, () => this.tasks.listConversations());
    ipcMain.handle(IPC.HISTORY_GET, (_e, id: string) => this.tasks.readConversation(id));

    ipcMain.handle(IPC.SETTINGS_GET, () => this.settingsView());
    ipcMain.handle(IPC.SETTINGS_SAVE, async (_e, next: Omit<AppSettingsView, "hasApiKey" | "keyStorageAvailable">) => {
      this.settings = { ...this.settings, ...next, blockedSites: next.blockedSites ?? [], warnBeforeQuit: next.warnBeforeQuit };
      this.settingsStore.save(this.settings);
      mkdirSync(this.settings.workspaceDir, { recursive: true });
      this.rebuildMenu();
      // The settings page can change the tab layout, which moves every window's page area.
      for (const shell of this.shells.values()) {
        shell.tabs.layout();
        shell.win.webContents.send(IPC.SHELL_LAYOUT_CHANGED, this.layoutState(shell));
      }
      await Promise.all([...this.shells.values()].map((shell) => shell.agent.updateSettings()));
    });
    ipcMain.handle(IPC.SETTINGS_SET_KEY, async (_e, key: string) => {
      const result = await this.settingsStore.saveApiKey(String(key).trim());
      await Promise.all([...this.shells.values()].map((shell) => shell.agent.updateSettings()));
      return result;
    });
    ipcMain.handle(IPC.SETTINGS_CLEAR_DATA, async () => {
      await session.fromPartition(MAIN_PARTITION).clearStorageData();
      await session.fromPartition(MAIN_PARTITION).clearCache();
    });
    ipcMain.handle(IPC.SETTINGS_PICK_DIR, async () => {
      const result = await dialog.showOpenDialog({ properties: ["openDirectory", "createDirectory"] });
      return result.canceled || !result.filePaths[0] ? null : result.filePaths[0];
    });
  }

  /** Rebuilds the application menu (C11). Re-run when settings that the menu reflects change. */
  rebuildMenu(): void {
    Menu.setApplicationMenu(
      buildAppMenu({
        warnBeforeQuit: this.settings.warnBeforeQuit,
        onWarnBeforeQuitToggle: (value) => {
          this.settings.warnBeforeQuit = value;
          this.settingsStore.save(this.settings);
          this.rebuildMenu();
        },
        onNewTab: () => this.forEachShell((s) => s.tabs.create(HOME_URL)),
        onReopenTab: () => this.forEachShell((s) => void s.tabs.reopenClosedTab()),
        onNewWindow: () => void this.openWindow({ partition: MAIN_PARTITION }),
        onNewTempWindow: () => void this.openWindow({ partition: `oab-temp-${Date.now().toString(36)}` }),
        onToggleRail: () => this.forEachShell((s) => this.setRailCollapsed(s, !s.railCollapsed)),
        verticalTabs: this.settings.tabLayout === "vertical",
        onToggleVerticalTabs: () => {
          this.settings.tabLayout = this.settings.tabLayout === "vertical" ? "horizontal" : "vertical";
          this.settingsStore.save(this.settings);
          this.rebuildMenu();
          for (const shell of this.shells.values()) {
            shell.tabs.layout();
            shell.win.webContents.send(IPC.SHELL_LAYOUT_CHANGED, this.layoutState(shell));
          }
        },
        onCloseTab: () => this.forEachShell((s) => s.tabs.closeActive()),
        onCloseWindow: () => this.forEachShell((s) => s.win.close()),
        onZoomIn: () => this.forEachShell((s) => s.tabs.zoomIn()),
        onZoomOut: () => this.forEachShell((s) => s.tabs.zoomOut()),
        onZoomReset: () => this.forEachShell((s) => s.tabs.zoomReset()),
        onReload: () => this.forEachShell((s) => s.tabs.reload()),
        onHardReload: () => this.forEachShell((s) => s.tabs.hardReload()),
        onStop: () => this.forEachShell((s) => s.tabs.stopLoading()),
        onDevTools: () => this.forEachShell((s) => s.tabs.activeDevTools()),
        onBack: () => this.forEachShell((s) => s.tabs.back()),
        onForward: () => this.forEachShell((s) => s.tabs.forward()),
        onFocusAddressBar: () => this.forEachShell((s) => s.win.webContents.send(IPC.SHELL_FOCUS_ADDRESS_BAR)),
        showFullUrls: this.settings.alwaysShowFullUrls,
        onToggleShowFullUrls: () => {
          this.settings.alwaysShowFullUrls = !this.settings.alwaysShowFullUrls;
          this.settingsStore.save(this.settings);
          this.rebuildMenu();
          for (const shell of this.shells.values()) shell.win.webContents.send(IPC.SHELL_LAYOUT_CHANGED, this.layoutState(shell));
        },
        showBookmarksBar: this.settings.showBookmarksBar,
        onToggleBookmarksBar: () => {
          this.settings.showBookmarksBar = !this.settings.showBookmarksBar;
          this.settingsStore.save(this.settings);
          this.rebuildMenu();
          for (const shell of this.shells.values()) {
            shell.tabs.layout();
            shell.win.webContents.send(IPC.SHELL_LAYOUT_CHANGED, this.layoutState(shell));
          }
        },
        onTogglePanel: () =>
          this.forEachShell((s) => {
            s.panelVisible = !s.panelVisible;
            s.tabs.layout();
            s.win.webContents.send(IPC.SHELL_LAYOUT_CHANGED, this.layoutState(s));
          }),
        onFind: () => this.forEachShell((s) => s.win.webContents.send(IPC.SHELL_OPEN_FIND)),
        onFindNext: () => this.forEachShell((s) => s.win.webContents.send(IPC.SHELL_FIND_NEXT)),
        onFindPrevious: () => this.forEachShell((s) => s.win.webContents.send(IPC.SHELL_FIND_PREVIOUS)),
        onPrint: () => this.forEachShell((s) => s.tabs.print()),
        onOpenHistory: () => this.forEachShell((s) => s.win.webContents.send(IPC.SHELL_OPEN_HISTORY)),
        onOpenDownloads: () => this.forEachShell((s) => s.win.webContents.send(IPC.SHELL_OPEN_DOWNLOADS)),
        onToggleBookmark: () => this.forEachShell((s) => s.win.webContents.send(IPC.SHELL_TOGGLE_BOOKMARK)),
      }),
    );
  }

  private setRailCollapsed(shell: Shell, collapsed: boolean): void {
    shell.railCollapsed = collapsed;
    shell.tabs.layout();
    shell.win.webContents.send(IPC.SHELL_LAYOUT_CHANGED, this.layoutState(shell));
  }

  private forEachShell(fn: (shell: Shell) => void): void {
    const focused = [...this.shells.values()].find((s) => s.win.isFocused()) ?? [...this.shells.values()][0];
    if (focused) fn(focused);
  }

  /** Whether the settings page is covering the page area; keeps new windows consistent. */
  setPageHidden(hidden: boolean): void {
    this.pageHidden = hidden;
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

const PERMISSION_LABELS: Record<PermissionKind, string> = {
  media: "摄像头和麦克风",
  geolocation: "位置信息",
  notifications: "通知",
  other: "此页面请求的权限",
};

/** Maps Chromium's permission names onto the four dialog kinds (E4). */
function permissionKindOf(permission: string): PermissionKind | null {
  if (permission === "media" || permission === "camera" || permission === "microphone") return "media";
  if (permission === "geolocation") return "geolocation";
  if (permission === "notifications") return "notifications";
  return "other";
}

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
}

function truncate(text: string, max = 32): string {
  const single = text.replace(/\s+/g, " ").trim();
  return single.length > max ? `${single.slice(0, max)}…` : single;
}

async function main(): Promise<void> {
  // Two instances on one profile would fight over the partition's databases (logins, storage).
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  loadDevEnv(app);
  const debuggingPort = await freeLoopbackPort();
  app.commandLine.appendSwitch("remote-debugging-port", String(debuggingPort));
  app.commandLine.appendSwitch("remote-debugging-address", "127.0.0.1");
  // Verification scripts (verify:bench) find the port here instead of parsing logs.
  mkdirSync(app.getPath("userData"), { recursive: true });
  writeFileSync(join(app.getPath("userData"), "debug-port"), String(debuggingPort));
  await app.whenReady();
  if (!existsSync(join(app.getPath("userData"), "settings.json")) && !process.env.DEEPSEEK_API_KEY) {
    console.error("[main] no API key yet; set one on the settings page");
  }
  await new ShellApp(debuggingPort, app.getPath("userData")).start();
  app.on("window-all-closed", () => app.quit());
}

main().catch((error) => {
  console.error(error);
  app.exit(1);
});
