// Phase 2 verification: control Electron tabs with Playwright from a utility process over CDP.
//   cd apps/desktop && pnpm verify:cdp
// Phase 4 verification (real model, real agent code) adds --agent:
//   cd apps/desktop && pnpm verify:agent
//
// What this exercises:
//   - the main process exposes Chromium remote debugging on a random loopback port
//   - the agent side (packages/browser-adapter) connects with chromium.connectOverCDP inside a
//     utility process and drives a specific tab without touching the others
//   - tab identity mapping (tab id <-> CDP target id) comes from the main process over a MessagePort
//   - a tab opened later by the main process is visible to the agent side
//   - with --agent: the tab registry is served to a pi session that drives the tabs (phase 4)
//
// This file is verification code, not the product's shell.

const { BrowserWindow, MessageChannelMain, WebContentsView, app, nativeTheme, utilityProcess } = require("electron");
const http = require("node:http");
const { existsSync } = require("node:fs");
const path = require("node:path");

const AGENT = process.argv.includes("--agent");
const WORKER = path.resolve(
  __dirname,
  AGENT ? "../../../packages/agent-core/verify/agent-worker.mjs" : "../../../packages/browser-adapter/verify/cdp-worker.mjs",
);
const PAGE_A = path.join(__dirname, "pages/tab-a.html");
const PAGE_B = path.join(__dirname, AGENT ? "pages/batch-form.html" : "pages/tab-b.html");
const WATCHDOG_MS = AGENT ? 300_000 : 60_000;

function freeLoopbackPort() {
  return new Promise((resolve, reject) => {
    const server = http.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function main() {
  const envFile = path.resolve(__dirname, "../../../.env");
  if (AGENT && existsSync(envFile)) process.loadEnvFile(envFile);
  const debuggingPort = await freeLoopbackPort();
  // Must be set before the app is ready.
  app.commandLine.appendSwitch("remote-debugging-port", String(debuggingPort));
  app.commandLine.appendSwitch("remote-debugging-address", "127.0.0.1");
  await app.whenReady();

  const win = new BrowserWindow({ width: 900, height: 600, title: "OAB CDP spike" });
  const tabs = new Map();
  let seq = 0;

  async function targetIdOf(webContents) {
    // Identity only: a short-lived debugger session gives the CDP target id of this WebContents.
    const { debugger: dbg } = webContents;
    dbg.attach("1.3");
    try {
      const { targetInfo } = await dbg.sendCommand("Target.getTargetInfo");
      return targetInfo.targetId;
    } finally {
      dbg.detach();
    }
  }

  async function createTab(file) {
    const id = `tab-${++seq}`;
    const view = new WebContentsView();
    win.contentView.addChildView(view);
    view.setBounds(win.getContentBounds());
    view.webContents.loadFile(file);
    await new Promise((resolve) => view.webContents.once("did-finish-load", resolve));
    const info = {
      id,
      targetId: await targetIdOf(view.webContents),
      url: view.webContents.getURL(),
      title: view.webContents.getTitle(),
    };
    tabs.set(id, { view, info });
    activeTab = id;
    return info;
  }

  let activeTab = null;
  function activate(id) {
    activeTab = id;
    for (const [tabId, { view }] of tabs) view.setVisible(tabId === id);
  }

  function listTabs() {
    return [...tabs.values()].map((t) => ({ ...t.info, active: t.info.id === activeTab }));
  }

  const a = await createTab(PAGE_A);
  const b = await createTab(PAGE_B);
  activate(a.id);

  const child = utilityProcess.fork(WORKER, [], { stdio: "pipe" });
  child.stdout.on("data", (d) => process.stdout.write(`[worker] ${d}`));
  child.stderr.on("data", (d) => process.stderr.write(`[worker] ${d}`));

  const { port1, port2 } = new MessageChannelMain();
  let finished = false;
  port1.on("message", async (event) => {
    const msg = event.data;
    if (msg.type === "done") {
      finished = true;
      console.log(`[main] worker pid=${child.pid} node=${process.versions.node} electron=${process.versions.electron}`);
      console.log(`[main] debugging port=${debuggingPort}`);
      for (const r of msg.results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}  ${r.detail}`);
      const failed = msg.results.filter((r) => !r.ok).length;
      console.log(`[main] ${msg.results.length - failed}/${msg.results.length} checks passed`);
      clearTimeout(watchdog);
      app.exit(failed ? 1 : 0);
      return;
    }
    if (msg.type === "rpc") {
      try {
        let result;
        if (msg.method === "tabs.list") result = listTabs();
        else if (msg.method === "tabs.activate") result = void activate(msg.params.id);
        else if (msg.method === "tabs.create") {
          result = await createTab(msg.params.file);
          if (!AGENT) activate(result.id);
        } else throw new Error(`unknown method ${msg.method}`);
        port1.postMessage({ type: "rpc-result", id: msg.id, ok: true, result });
      } catch (error) {
        port1.postMessage({ type: "rpc-result", id: msg.id, ok: false, error: String(error) });
      }
    }
  });
  port1.start();

  const watchdog = setTimeout(() => {
    console.error(`[main] watchdog: no result after ${WATCHDOG_MS} ms`);
    app.exit(3);
  }, WATCHDOG_MS);

  child.postMessage({ type: "init", debuggingPort, files: { a: PAGE_A, b: PAGE_B }, dark: nativeTheme.shouldUseDarkColors, reducedMotion: nativeTheme.shouldUseReducedMotion ?? false }, [port2]);
  // A worker that dies before reporting (e.g. a syntax error at load) must fail fast, not hit the watchdog.
  child.on("exit", (code) => {
    if (finished) return;
    console.error(`[main] worker exited early with code ${code}`);
    clearTimeout(watchdog);
    app.exit(4);
  });
  console.log(`[main] worker started, pid=${child.pid}`);
}

main().catch((error) => {
  console.error(error);
  app.exit(2);
});
