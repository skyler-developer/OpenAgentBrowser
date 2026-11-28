// Shell main process: opens the window, owns tabs, exposes tab and agent operations over IPC, and
// turns on loopback-only remote debugging so the agent process can drive tabs over CDP.

import { BrowserWindow, app, ipcMain, shell } from "electron";
import http from "node:http";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { IPC, type AgentMode, type AgentState, type TabSummary } from "../shared/ipc";
import { HOME_URL, TabManager } from "./tabs";
import { AgentProcess } from "./agent";

/** Height of the top strip (tabs + address bar); page views start below it. */
const STRIP_HEIGHT = 44;
/** Width of the agent sidebar; page views end left of it. */
const SIDEBAR_WIDTH = 360;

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

/** Demo stage: the model key comes from the environment, or from the repo's .env in development. */
function loadModelCredentials(): { provider: string; apiKey: string } | null {
  const devEnv = join(import.meta.dirname, "../../../../.env");
  if (!process.env.DEEPSEEK_API_KEY && existsSync(devEnv)) process.loadEnvFile(devEnv);
  const apiKey = process.env.DEEPSEEK_API_KEY;
  return apiKey ? { provider: "deepseek", apiKey } : null;
}

async function main(): Promise<void> {
  const debuggingPort = await freeLoopbackPort();
  app.commandLine.appendSwitch("remote-debugging-port", String(debuggingPort));
  app.commandLine.appendSwitch("remote-debugging-address", "127.0.0.1");
  // Verification scripts (verify:bench) find the port here instead of parsing logs.
  mkdirSync(app.getPath("userData"), { recursive: true });
  writeFileSync(join(app.getPath("userData"), "debug-port"), String(debuggingPort));
  await app.whenReady();

  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    title: "OpenAgentBrowser",
    webPreferences: { preload: join(import.meta.dirname, "../preload/index.js"), sandbox: true },
  });
  // Demo stage: an in-memory partition, so every launch starts with a clean login state.
  const partition = `oab-session-${Date.now().toString(36)}`;
  const tabs = new TabManager({
    contentView: win.contentView,
    partition,
    bounds: () => {
      const { width, height } = win.getContentBounds();
      return { x: 0, y: STRIP_HEIGHT, width: Math.max(0, width - SIDEBAR_WIDTH), height: Math.max(0, height - STRIP_HEIGHT) };
    },
  });
  win.on("resize", () => tabs.layout());

  // Tabs IPC.
  ipcMain.handle(IPC.TABS_LIST, () => tabs.list());
  ipcMain.handle(IPC.TABS_CREATE, () => tabs.create(HOME_URL));
  ipcMain.handle(IPC.TABS_ACTIVATE, (_event, id: string) => tabs.activate(id));
  ipcMain.handle(IPC.TABS_CLOSE, (_event, id: string) => tabs.close(id));
  ipcMain.handle(IPC.TABS_NAVIGATE, (_event, input: string) => tabs.navigate(input));
  ipcMain.handle(IPC.TABS_BACK, () => tabs.back());
  ipcMain.handle(IPC.TABS_FORWARD, () => tabs.forward());
  ipcMain.handle(IPC.TABS_RELOAD, () => tabs.reload());
  const pushTabs = () => win.webContents.send(IPC.TABS_CHANGED, tabs.list() satisfies TabSummary[]);
  tabs.onChange(pushTabs);

  // Agent IPC.
  const credentials = loadModelCredentials();
  // Deliverables go to the user's Downloads folder, one sub-folder per task (decided for the Demo).
  const workspaceDir = join(app.getPath("downloads"), "OpenAgentBrowser");
  mkdirSync(workspaceDir, { recursive: true });
  const agent = credentials
    ? new AgentProcess({
        debuggingPort,
        ...credentials,
        workspaceDir,
        tabs,
        onEvent: (event) => win.webContents.send(IPC.AGENT_EVENT, event),
        onState: (state: AgentState) => win.webContents.send(IPC.AGENT_STATE_CHANGED, state),
        onMode: (mode: AgentMode) => win.webContents.send(IPC.AGENT_MODE_CHANGED, mode),
      })
    : null;
  if (!agent) console.error("[main] DEEPSEEK_API_KEY is not set; the agent panel will refuse prompts");
  ipcMain.handle(IPC.AGENT_STATE, () => agent?.currentState() ?? "stopped");
  ipcMain.handle(IPC.AGENT_MODE, () => agent?.currentMode() ?? "chat");
  ipcMain.handle(IPC.AGENT_SET_MODE, (_event, mode: AgentMode) => agent?.setMode(mode));
  // Only files inside the deliverables directory can be revealed from the panel.
  ipcMain.handle(IPC.AGENT_REVEAL, (_event, requested: string) => {
    const target = resolve(workspaceDir, requested);
    const rel = relative(workspaceDir, target);
    if (rel.startsWith("..") || isAbsolute(rel)) throw new Error("refusing to reveal a path outside the deliverables directory");
    shell.showItemInFolder(target);
  });
  ipcMain.handle(IPC.AGENT_PROMPT, (_event, text: string) => {
    if (!agent) throw new Error("DEEPSEEK_API_KEY is not set");
    agent.prompt(text);
  });
  ipcMain.handle(IPC.AGENT_CANCEL, () => agent?.cancel());
  app.on("before-quit", () => agent?.kill());

  // electron-vite sets ELECTRON_RENDERER_URL in dev (HMR); otherwise load the built renderer.
  const rendererUrl = process.env.ELECTRON_RENDERER_URL;
  if (rendererUrl) await win.loadURL(rendererUrl);
  else await win.loadFile(join(import.meta.dirname, "../renderer/index.html"));
  await tabs.create(HOME_URL);
  app.on("window-all-closed", () => app.quit());
}

main().catch((error) => {
  console.error(error);
  app.exit(1);
});
