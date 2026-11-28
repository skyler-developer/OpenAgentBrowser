// Shell main process: opens the window, owns tabs, exposes tab operations over IPC, and turns on
// loopback-only remote debugging so the agent process can drive tabs over CDP.

import { BrowserWindow, ipcMain, app } from "electron";
import http from "node:http";
import { join } from "node:path";
import { IPC, type TabSummary } from "../shared/ipc";
import { TabManager } from "./tabs";

/** Height of the renderer's tab strip; page views start below it. */
const STRIP_HEIGHT = 44;
const HOME_URL = "about:blank";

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

async function main(): Promise<void> {
  const debuggingPort = await freeLoopbackPort();
  app.commandLine.appendSwitch("remote-debugging-port", String(debuggingPort));
  app.commandLine.appendSwitch("remote-debugging-address", "127.0.0.1");
  await app.whenReady();

  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    title: "OpenAgentBrowser",
    webPreferences: { preload: join(import.meta.dirname, "../preload/index.js"), sandbox: true },
  });
  const tabs = new TabManager(win.contentView, () => {
    const { width, height } = win.getContentBounds();
    return { x: 0, y: STRIP_HEIGHT, width, height: height - STRIP_HEIGHT };
  });
  win.on("resize", () => tabs.layout());

  ipcMain.handle(IPC.TABS_LIST, () => tabs.list());
  ipcMain.handle(IPC.TABS_CREATE, () => tabs.create(HOME_URL));
  ipcMain.handle(IPC.TABS_ACTIVATE, (_event, id: string) => tabs.activate(id));
  ipcMain.handle(IPC.TABS_CLOSE, (_event, id: string) => tabs.close(id));
  tabs.onChange((list: TabSummary[]) => win.webContents.send(IPC.TABS_CHANGED, list));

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
