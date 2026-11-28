// Shell main process. Each window owns its tabs and one agent process; settings and task history are
// global. Remote debugging is turned on for loopback only so the agent processes can drive tabs over CDP.

import { BrowserWindow, Menu, app, dialog, ipcMain, safeStorage, session, shell } from "electron";
import http from "node:http";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import type { AgentMode, AgentSettings } from "@oab/agent-core";
import {
  IPC,
  type AgentState,
  type AppSettingsView,
  type TabSummary,
} from "../shared/ipc";
import { AgentProcess } from "./agent";
import { SettingsStore, loadDevEnv, type AppSettings } from "./settings";
import { HOME_URL, TabManager } from "./tabs";
import { TaskStore } from "./task-store";

/** Height of the top strip (tabs + address bar); page views start below it. */
const STRIP_HEIGHT = 44;
/** Width of the agent sidebar; page views end left of it. */
const SIDEBAR_WIDTH = 360;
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
}

export class ShellApp {
  private readonly shells = new Map<number, Shell>();
  private readonly settingsStore: SettingsStore;
  private readonly tasks: TaskStore;
  private settings!: AppSettings;
  private pageHidden = false;

  constructor(
    private readonly debuggingPort: number,
    private readonly userData: string,
  ) {
    this.settingsStore = new SettingsStore(userData);
    this.tasks = new TaskStore(userData);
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
    this.registerIpc();
    this.registerMenu();
    await this.openWindow({ partition: MAIN_PARTITION });
  }

  private async openWindow(options: { partition: string }): Promise<Shell> {
    const win = new BrowserWindow({
      width: 1400,
      height: 900,
      title: "OpenAgentBrowser",
      webPreferences: { preload: join(import.meta.dirname, "../preload/index.js"), sandbox: true },
    });
    const temporary = !options.partition.startsWith("persist:");
    win.setTitle(temporary ? "OpenAgentBrowser — 临时窗口" : "OpenAgentBrowser");
    const tabs = new TabManager({
      contentView: win.contentView,
      partition: options.partition,
      bounds: () => {
        const { width, height } = win.getContentBounds();
        return { x: 0, y: STRIP_HEIGHT, width: Math.max(0, width - SIDEBAR_WIDTH), height: Math.max(0, height - STRIP_HEIGHT) };
      },
    });
    win.on("resize", () => tabs.layout());
    // Keep the window title ours; the renderer document title would otherwise overwrite it.
    win.webContents.on("page-title-updated", (event) => event.preventDefault());
    const shellRecord: Shell = { win, tabs, agent: null as unknown as AgentProcess };
    const agent = new AgentProcess({
      debuggingPort: this.debuggingPort,
      agentDir: this.agentDir,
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

  private async settingsView(): Promise<AppSettingsView> {
    return {
      provider: this.settings.provider,
      defaultMode: this.settings.defaultMode,
      workspaceDir: this.settings.workspaceDir,
      blockedSites: this.settings.blockedSites,
      hasApiKey: (await this.settingsStore.loadApiKey()) !== null,
      keyStorageAvailable: await safeStorage.isAsyncEncryptionAvailable(),
    };
  }

  private registerIpc(): void {
    // Per-window handlers resolve the window from the sender.
    const perWindow = <T>(fn: (shell: Shell, ...args: unknown[]) => T | Promise<T>) =>
      (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => fn(this.shellFor(event.sender.id), ...args);

    ipcMain.handle(IPC.TABS_LIST, perWindow((s) => s.tabs.list()));
    ipcMain.handle(IPC.TABS_CREATE, perWindow((s) => s.tabs.create(HOME_URL)));
    ipcMain.handle(IPC.TABS_ACTIVATE, perWindow((s, id) => s.tabs.activate(String(id))));
    ipcMain.handle(IPC.TABS_CLOSE, perWindow((s, id) => s.tabs.close(String(id))));
    ipcMain.handle(IPC.TABS_NAVIGATE, perWindow((s, input) => s.tabs.navigate(String(input))));
    ipcMain.handle(IPC.TABS_BACK, perWindow((s) => s.tabs.back()));
    ipcMain.handle(IPC.TABS_FORWARD, perWindow((s) => s.tabs.forward()));
    ipcMain.handle(IPC.TABS_RELOAD, perWindow((s) => s.tabs.reload()));
    ipcMain.handle(IPC.SHELL_SET_PAGE_HIDDEN, perWindow((s, hidden) => s.tabs.setHidden(Boolean(hidden))));

    ipcMain.handle(IPC.AGENT_STATE, perWindow((s) => s.agent.currentState()));
    ipcMain.handle(IPC.AGENT_MODE, perWindow((s) => s.agent.currentMode()));
    ipcMain.handle(IPC.AGENT_SET_MODE, perWindow((s, mode) => s.agent.setMode(mode as AgentMode)));
    ipcMain.handle(IPC.AGENT_RESET, perWindow((s) => s.agent.reset()));
    ipcMain.handle(IPC.AGENT_PROMPT, (event, text, resume) => {
      const resumeFile = typeof resume === "string" ? resume : undefined;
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

    ipcMain.handle(IPC.HISTORY_LIST, () => this.tasks.list());
    ipcMain.handle(IPC.HISTORY_GET, (_e, id: string) => this.tasks.read(String(id)));

    ipcMain.handle(IPC.SETTINGS_GET, () => this.settingsView());
    ipcMain.handle(IPC.SETTINGS_SAVE, async (_e, next: Omit<AppSettingsView, "hasApiKey" | "keyStorageAvailable">) => {
      this.settings = { ...this.settings, ...next, blockedSites: next.blockedSites ?? [] };
      this.settingsStore.save(this.settings);
      mkdirSync(this.settings.workspaceDir, { recursive: true });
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

  private registerMenu(): void {
    const menu = Menu.buildFromTemplate([
      { role: "appMenu" },
      { role: "editMenu" },
      { role: "viewMenu" },
      { role: "windowMenu" },
      {
        label: "Shell",
        submenu: [
          { label: "New Temporary Window", accelerator: "CmdOrCtrl+Shift+N", click: () => void this.openWindow({ partition: `oab-temp-${Date.now().toString(36)}` }) },
        ],
      },
    ]);
    Menu.setApplicationMenu(menu);
  }

  /** Whether the settings page is covering the page area; keeps new windows consistent. */
  setPageHidden(hidden: boolean): void {
    this.pageHidden = hidden;
  }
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
