// End-to-end Chrome extension verification. Node orchestrates three real Electron launches so
// disabled/enabled restoration is tested across process boundaries with one disposable profile.
const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const { mkdir, mkdtemp, readFile, rename, rmdir, rm, stat, writeFile } = require("node:fs/promises");
const http = require("node:http");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { promisify } = require("node:util");

const fixture = join(__dirname, "extension-fixture");
const execFileAsync = promisify(execFile);

async function until(label, predicate, timeout = 12_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  assert.fail(`timed out: ${label}`);
}

async function orchestrate() {
  const electron = require("electron");
  const profile = await mkdtemp(join(tmpdir(), "oab-chrome-extensions-"));
  const server = http.createServer((request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(`<!doctype html><title>MV3 target</title><main id="target">${request.url}</main>`);
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    await writeFile(join(profile, "settings.json"), JSON.stringify({ workspaceDir: profile }));
    let id = "";
    for (const stage of ["install", "disabled-restart", "enabled-restart"]) {
      console.log(`RUN: ${stage}`);
      const { stdout, stderr } = await execFileAsync(electron, [__filename, "--stage", stage, profile, baseUrl, id], {
        timeout: 50_000,
        maxBuffer: 4 * 1024 * 1024,
        env: { ...process.env },
      });
      process.stdout.write(stdout);
      process.stderr.write(stderr);
      if (stage === "install") {
        const registry = JSON.parse(await readFile(join(profile, "chrome-extensions.json"), "utf8"));
        id = registry.extensions[0]?.id ?? "";
        assert.match(id, /^[a-p]{32}$/);
        assert.equal(registry.extensions[0].enabled, false);
      }
    }
    console.log("PASS: MV3 install, permissions, APIs, native popup, isolation, disable/enable, two restarts and uninstall");
  } finally {
    server.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function runStage(stage, profile, baseUrl, knownId) {
  const { app, BrowserWindow, dialog, nativeTheme, session, webContents } = require("electron");
  const watchdog = setTimeout(() => { console.error("extension verification timed out"); app.exit(1); }, 40_000);
  const prompts = [];
  let accept = false;
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [fixture] });
  dialog.showMessageBox = async (...args) => {
    const options = args.at(-1);
    prompts.push(options);
    return { response: accept ? 1 : 0 };
  };
  app.on("before-quit", (event) => event.preventDefault());
  app.setPath("userData", profile);
  let shellWindow;
  try {
    await import("../out/main/index.js");
    await until("browser shell", () => BrowserWindow.getAllWindows().some((win) => win.webContents.getURL().includes("/renderer/")));
    shellWindow = BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().includes("/renderer/"));
    const js = (fn, ...args) => shellWindow.webContents.executeJavaScript(`(${fn})(...${JSON.stringify(args)})`);
    const view = () => js(() => window.oab.chromeExtensions.view());
    const mainSession = session.fromPartition("persist:oab-main");
    const createPage = async (path, expectScript) => {
      const summary = await js((url) => window.oab.tabs.create(url), `${baseUrl}${path}`);
      const contents = webContents.fromId(summary.webContentsId);
      await until(`page loaded ${path}`, () => !contents.isDestroyed() && !contents.isLoading());
      if (expectScript) {
        await until(`content script ${path}`, () => contents.executeJavaScript("document.querySelector('#mv3-content-script')?.textContent")
          .then((text) => text === `content-script:${path}`).catch(() => false));
      } else {
        await new Promise((resolve) => setTimeout(resolve, 150));
        assert.equal(await contents.executeJavaScript("document.querySelector('#mv3-content-script')"), null);
      }
      return summary;
    };
    const openSettings = async () => {
      await js(() => document.querySelector('button[aria-label="管理 Chrome 扩展"]').click());
      await until("extension settings", () => js(() => Boolean(document.querySelector(".chrome-extension-settings"))));
    };
    const closeSettings = async () => {
      await js(() => document.querySelector('button[aria-label="Close settings"]').click());
      await until("settings closed", () => js(() => !document.querySelector(".settings")));
    };

    if (stage === "install") {
      assert.equal(await js(() => window.oab.chromeExtensions.installUnpacked()), null);
      assert.equal((await view()).entries.length, 0);
      assert.equal(prompts[0].defaultId, 0);
      assert.equal(prompts[0].cancelId, 0);
      assert.match(prompts[0].detail, /storage/);
      assert.match(prompts[0].detail, /127\.0\.0\.1/);

      accept = true;
      await openSettings();
      await js(() => [...document.querySelectorAll("button")].find((button) => button.textContent === "加载本地扩展…").click());
      await until("unpacked extension installed", async () => {
        const entry = (await view()).entries[0];
        return entry?.source === "unpacked" && entry.enabled;
      });
      const entry = (await view()).entries[0];
      const id = entry.id;
      assert.equal(entry.name, "OAB MV3 Verification");
      assert.equal(entry.manifestVersion, 3);
      assert.equal(entry.source, "unpacked");
      assert.equal(entry.enabled, true);
      assert.equal(entry.hasAction, true);
      assert.equal(entry.hasOptions, true);
      await until("registry persisted after install", async () => {
        try {
          const registry = JSON.parse(await readFile(join(profile, "chrome-extensions.json"), "utf8"));
          return registry.extensions.some((item) => item.id === id && item.source === "unpacked" && item.enabled);
        } catch {
          return false;
        }
      });
      const registry = JSON.parse(await readFile(join(profile, "chrome-extensions.json"), "utf8"));
      assert.notEqual(registry.extensions[0].path, fixture);
      assert.equal((await stat(registry.extensions[0].path)).isDirectory(), true);

      const normal = await createPage("/installed", true);
      await openSettings();
      await until("install action settled", () => js((id) => {
        const article = document.querySelector(`[data-extension-id="${id}"]`);
        const button = [...article.querySelectorAll("button")].find((item) => item.textContent === "选项");
        return button && !button.disabled;
      }, id));
      await js((id) => {
        const article = document.querySelector(`[data-extension-id="${id}"]`);
        [...article.querySelectorAll("button")].find((button) => button.textContent === "选项").click();
      }, id);
      await until("extension options tab", () => js(() => window.oab.tabs.list().then((tabs) =>
        tabs.find((tab) => tab.active)?.url.includes("/options.html"))));
      let tabs = await js(() => window.oab.tabs.list());
      const optionsTab = tabs.find((tab) => tab.active);
      const options = webContents.fromId(optionsTab.webContentsId);
      await until("service worker, storage and tabs.query", () => options.executeJavaScript(`window.runProbe().then((result) =>
        result.ok && result.stored.optionsProbe && result.stored.workerStarted && result.hasHttpTab && result.tabCount >= 2)`).catch(() => false));
      const created = await options.executeJavaScript(`window.runProbe(${JSON.stringify(`${baseUrl}/created-by-extension`)})`);
      assert.equal(created.ok, true);
      assert.equal(typeof created.created.id, "number");
      await until("chrome.tabs.create uses a real OAB tab", () => js((expected) => window.oab.tabs.list().then((tabs) =>
        tabs.some((tab) => tab.url === expected)), `${baseUrl}/created-by-extension`));

      await js((id) => window.oab.tabs.activate(id), normal.id);
      shellWindow.focus();
      await until("browser action button", () => js((id) => {
        const list = document.querySelector("browser-action-list");
        return Boolean(list?.shadowRoot?.querySelector(`[id="${id}"]`));
      }, id));
      await js((id) => document.querySelector("browser-action-list").shadowRoot.querySelector(`[id="${id}"]`).click(), id);
      await until("native action popup", () => BrowserWindow.getAllWindows().some((win) => win.webContents.getURL().includes("/popup.html") && win.isVisible()));
      const popup = BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().includes("/popup.html"));
      await until("popup storage and runtime messaging", () => popup.webContents.executeJavaScript(`document.body.dataset.ready === "true" &&
        JSON.parse(document.querySelector("#result").textContent).probe.ok`).catch(() => false));
      assert(popup.getBounds().width > 0 && popup.getBounds().height > 0);
      await writeFile("/tmp/oab-chrome-extension-popup.png", (await popup.webContents.capturePage()).toPNG());
      popup.close();

      await js(() => window.oab.shell.newTemporaryWindow());
      await until("temporary shell", () => BrowserWindow.getAllWindows().some((win) =>
        win !== shellWindow && win.webContents.getURL().includes("/renderer/")));
      const temporary = BrowserWindow.getAllWindows().find((win) =>
        win !== shellWindow && win.webContents.getURL().includes("/renderer/"));
      await until("temporary extension isolation", () => temporary.webContents.executeJavaScript(`window.oab.chromeExtensions.view().then((view) =>
        !view.managementAvailable && view.entries.length === 0 && !customElements.get("browser-action-list") && !document.querySelector("browser-action-list") &&
        window.oab.shell.layout().then((layout) => !layout.chromeExtensionsAvailable))`).catch(() => false));
      const temporaryError = await temporary.webContents.executeJavaScript(`window.oab.chromeExtensions.setEnabled(${JSON.stringify(id)}, true).then(() => "", (error) => error.message)`);
      assert.match(temporaryError, /临时窗口/);
      temporary.close();
      shellWindow.focus();

      const invalidBoolean = await js((id) => window.oab.chromeExtensions.setEnabled(id, "false").then(() => "", (error) => error.message), id);
      assert.match(invalidBoolean, /布尔值/);
      const invalidId = await js((id) => window.oab.chromeExtensions.setEnabled([id], false).then(() => "", (error) => error.message), id);
      assert.match(invalidId, /扩展 ID/);
      const promptCount = prompts.length;
      const duplicateError = await js(() => window.oab.chromeExtensions.installUnpacked().then(() => "", (error) => error.message));
      assert.match(duplicateError, /已安装/);
      assert.equal(prompts.length, promptCount, "duplicate install is rejected before another permission prompt");
      assert.equal(mainSession.extensions.getExtension(id).id, id);

      const recordsPath = join(profile, "chrome-extensions.json");
      const backup = `${recordsPath}.bak`;
      await rename(recordsPath, backup);
      try {
        await mkdir(recordsPath);
        await assert.rejects(js((id) => window.oab.chromeExtensions.setEnabled(id, false), id));
        assert.equal(mainSession.extensions.getExtension(id).id, id, "failed registry write leaves the loaded extension alone");
        assert.equal((await view()).entries[0].enabled, true);
      } finally {
        await rmdir(recordsPath);
        await rename(backup, recordsPath);
      }
      await js((id) => window.oab.chromeExtensions.setEnabled(id, false), id);
      assert.equal(Boolean(mainSession.extensions.getExtension(id)), false);
      await createPage("/disabled", false);
      const disabledRegistry = JSON.parse(await readFile(join(profile, "chrome-extensions.json"), "utf8"));
      assert.equal(disabledRegistry.extensions[0].enabled, false);
      console.log(`PASS: install ${id}, MV3 APIs, native popup, temporary isolation and disabled state`);
    } else if (stage === "disabled-restart") {
      const id = knownId;
      assert.equal(Boolean(mainSession.extensions.getExtension(id)), false, "disabled extension must not load during startup");
      await createPage("/disabled-restart", false);
      await js((id) => window.oab.chromeExtensions.setEnabled(id, true), id);
      await until("extension enabled after restart", () => Boolean(mainSession.extensions.getExtension(id)));
      await createPage("/enabled-again", true);
      const registry = JSON.parse(await readFile(join(profile, "chrome-extensions.json"), "utf8"));
      assert.equal(registry.extensions[0].enabled, true);
      console.log("PASS: disabled restart stayed unloaded; explicit enable restored content scripts");
    } else if (stage === "enabled-restart") {
      const id = knownId;
      assert.equal(mainSession.extensions.getExtension(id).id, id, "enabled extension restored during startup");
      await createPage("/enabled-restart", true);
      const optionsTab = await js((url) => window.oab.tabs.create(url), `chrome-extension://${id}/options.html`);
      const options = webContents.fromId(optionsTab.webContentsId);
      await until("storage persists across restarts", () => options.executeJavaScript(`window.runProbe().then((result) =>
        result.ok && result.stored.optionsProbe && result.stored.workerStarted && result.stored.workerStarts >= 1)`).catch(() => false));

      await openSettings();
      for (const theme of ["light", "dark"]) {
        nativeTheme.themeSource = theme;
        await until(`${theme} extension settings painted`, () => js((theme) => matchMedia(`(prefers-color-scheme: ${theme})`).matches, theme));
        assert(await js(() => {
          const body = document.querySelector(".settings-body");
          const entry = document.querySelector(".chrome-extension-entry");
          return body.scrollWidth <= body.clientWidth && entry.getBoundingClientRect().right <= body.getBoundingClientRect().right;
        }), `${theme} extension settings has no horizontal overflow`);
        await writeFile(`/tmp/oab-chrome-extensions-settings-${theme}.png`, (await shellWindow.webContents.capturePage()).toPNG());
      }
      shellWindow.setContentSize(760, 700);
      await until("narrow extension settings", () => js(() => {
        const body = document.querySelector(".settings-body");
        const entry = document.querySelector(".chrome-extension-entry");
        return body.scrollWidth <= body.clientWidth && entry.getBoundingClientRect().right <= body.getBoundingClientRect().right;
      }));
      await writeFile("/tmp/oab-chrome-extensions-settings-narrow-dark.png", (await shellWindow.webContents.capturePage()).toPNG());

      const remove = () => js((id) => {
        const article = document.querySelector(`[data-extension-id="${id}"]`);
        [...article.querySelectorAll("button")].find((button) => button.textContent === "移除").click();
      }, id);
      await remove();
      await until("cancel uninstall preserves extension", async () => (await view()).entries.length === 1);
      const beforeUninstall = JSON.parse(await readFile(join(profile, "chrome-extensions.json"), "utf8"));
      const managedPath = beforeUninstall.extensions[0].path;
      accept = true;
      await remove();
      await until("uninstall removes registry entry", async () => (await view()).entries.length === 0);
      assert.equal(Boolean(mainSession.extensions.getExtension(id)), false);
      const registry = JSON.parse(await readFile(join(profile, "chrome-extensions.json"), "utf8"));
      assert.deepEqual(registry.extensions, []);
      await assert.rejects(stat(managedPath), /ENOENT/);

      const concurrent = await js(() => Promise.allSettled([
        window.oab.chromeExtensions.installUnpacked(),
        window.oab.chromeExtensions.installUnpacked(),
      ]).then((results) => results.map((result) => result.status)));
      assert.deepEqual(concurrent.sort(), ["fulfilled", "rejected"], "concurrent duplicate installs are serialized");
      await until("one extension survives concurrent installation", async () => (await view()).entries.length === 1);
      const reinstalled = (await view()).entries[0];
      await js((id) => window.oab.chromeExtensions.uninstall(id), reinstalled.id);
      await until("concurrent verification cleanup", async () => (await view()).entries.length === 0);
      await closeSettings();
      console.log("PASS: enabled restart restored storage and scripts; responsive settings, confirmed uninstall and concurrent install serialization passed");
    } else {
      throw new Error(`unknown stage: ${stage}`);
    }
  } finally {
    for (const win of BrowserWindow.getAllWindows()) win.destroy();
    clearTimeout(watchdog);
  }
}

const run = process.argv[2] === "--stage"
  ? runStage(process.argv[3], process.argv[4], process.argv[5], process.argv[6])
  : orchestrate();

run.then(() => {
  if (process.versions.electron) require("electron").app.exit(0);
}).catch((error) => {
  console.error(error);
  if (process.versions.electron) require("electron").app.exit(1);
  else process.exitCode = 1;
});
