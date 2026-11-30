// Verify bundled tab views and installed command plugins in Electron with a disposable profile.
const assert = require("node:assert/strict");
const { mkdtemp, mkdir, readFile, rm, symlink, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { app, BrowserWindow, dialog, Menu } = require("electron");

const demo = join(__dirname, "plugins", "tab-inspector");
const watchdog = setTimeout(() => { console.error("plugin verification timed out"); app.exit(1); }, 45_000);

async function until(label, predicate) {
  const end = Date.now() + 5000;
  while (Date.now() < end) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  assert.fail(`timed out: ${label}`);
}

async function main() {
  const profile = await mkdtemp(join(tmpdir(), "oab-plugins-"));
  app.on("before-quit", (event) => event.preventDefault());
  const originalDialog = dialog.showOpenDialog;
  const originalPopup = Menu.prototype.popup;
  let popup;
  let selected = demo;
  try {
    app.setPath("userData", profile);
    const workspaceDir = join(profile, "workspace");
    const catalog = join(profile, "plugins-v1.json");
    const manifest = JSON.parse(await readFile(join(demo, "plugin.json"), "utf8"));
    await mkdir(workspaceDir);
    await writeFile(join(profile, "settings.json"), JSON.stringify({ workspaceDir }));
    await writeFile(catalog, JSON.stringify([{
      manifest: { ...manifest, id: "example.old", capabilities: ["tabs.layout"] },
      source: "() => { throw new Error('obsolete plugin must not be loaded'); }", enabled: true,
    }]));
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] });
    Menu.prototype.popup = function () { popup = this; };
    await import("../out/main/index.js");
    await until("browser shell", () => BrowserWindow.getAllWindows().length === 1);
    const window = BrowserWindow.getAllWindows()[0];
    const js = (fn, ...args) => window.webContents.executeJavaScript(`(${fn})(...${JSON.stringify(args)})`);
    const view = () => js(() => window.oab.plugins.view());
    const click = (selector, text) => js((selector, text) => {
      const button = [...document.querySelectorAll(selector)].find((item) => !text || item.textContent.trim() === text);
      button?.click();
      return Boolean(button);
    }, selector, text);
    const exists = (selector) => js((selector) => Boolean(document.querySelector(selector)), selector);
    const appItems = (label) => Menu.getApplicationMenu().items.find((item) => item.label === label)?.submenu?.items ?? [];
    const openSettings = async () => {
      assert(await click('button[title="设置"]'));
      await until("open plugin settings", () => click(".settings-nav button", "插件"));
    };
    const closeSettings = async () => {
      assert(await click('button[aria-label="Close settings"]'));
      await until("plugin settings close", async () => !await exists(".settings"));
    };
    await until("default tabs ready", () => exists(".strip-tab.active").catch(() => false));
    assert.equal((await view()).installed[0]?.status, "failed");
    assert.equal((await view()).toolbar.length, 0);
    assert.equal(JSON.parse(await readFile(catalog, "utf8"))[0].enabled, false);
    assert((await js(() => window.oab.plugins.uninstall("example.old"))).ok, "obsolete plugin remains removable");
    const ids = await js(async () => {
      const [first] = await window.oab.tabs.list();
      const second = await window.oab.tabs.create();
      const third = await window.oab.tabs.create();
      await window.oab.tabs.activate(first.id);
      return [first.id, second.id, third.id];
    });
    const readTabs = () => js(() => window.oab.tabs.list());
    const grouped = '[data-product-plugin="oab.tab-groups"]';
    const groupHeading = `${grouped} .grouped-heading`;
    const groupCount = (count) => js((selector, count) => document.querySelectorAll(selector).length === count, `${grouped} .grouped-tab`, count);
    const toggle = '.settings-body input[type="checkbox"]';
    await openSettings();
    assert(await click(toggle));
    await closeSettings();
    await until("optional plugin replaces horizontal provider", () => exists(`${grouped}[data-product-region="window.topTabs"]`));
    assert(await click('button[aria-label="为当前标签新建分组"]'));
    await until("active group member is hidden from the main list", async () => await groupCount(2) && await exists(`${groupHeading}[data-active][aria-expanded=false]`));

    const dragIntoGroup = () => js((grouped) => {
      const from = document.querySelector(`${grouped} .grouped-tab-link`);
      const target = document.querySelector(`${grouped} .grouped-heading`);
      const dt = new DataTransfer();
      from.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer: dt }));
      window.testTabDrag = dt;
      return Boolean(from.draggable && target);
    }, grouped);
    const sendDrag = (type) => js((type, selector) => {
      const target = document.querySelector(selector);
      const accepted = !target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: window.testTabDrag }));
      if (type === "drop") delete window.testTabDrag;
      return accepted;
    }, type, groupHeading);
    assert(await dragIntoGroup());
    assert(await sendDrag("dragover"));
    await until("group drop preview", () => exists(`${groupHeading}[data-drop]`));
    assert(await sendDrag("drop"));
    await until("drop updates only the group view", () => groupCount(1));
    assert.deepEqual((await readTabs()).map(({ id }) => id), ids);
    assert(await click(groupHeading));
    await until("horizontal group opens its members", async () => await groupCount(2) && await exists(`${grouped} .grouped-members`));
    assert(await click(".grouped-members button", "改名"));
    await js(() => {
      const input = document.querySelector('.grouped-edit input');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "研究");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    assert(await click(".grouped-edit button", "保存"));
    assert(await click(`${grouped} button`, "返回标签栏"));
    await until("group renamed", () => exists(`${groupHeading}[aria-label="研究"]`));
    appItems("View").find((item) => item.label === "Show Vertical Tabs").click();
    await until("same group in vertical region", () => exists(`${grouped}[data-product-region="window.verticalTabs"] .grouped-heading[aria-label="研究"]`));
    assert(await click(groupHeading));
    await until("vertical group expands inline", () => groupCount(3));
    await js((id) => window.oab.tabs.togglePin(id), ids[1]);
    await until("pinned tab removed from group", () => js(() => document.querySelectorAll(".grouped-members .grouped-tab").length === 1));
    const before = await readTabs();
    await openSettings();
    assert(await click(toggle));
    await closeSettings();
    await until("disable restores the plain vertical plugin", () => exists('[data-product-plugin="oab.vertical-tabs"] .rail-tab.active'));
    assert.deepEqual((await readTabs()).map(({ id, active, pinned }) => ({ id, active, pinned })), before.map(({ id, active, pinned }) => ({ id, active, pinned })));
    console.log("PASS: optional tab groups, drag, rename, horizontal member view, vertical tree, pin cleanup and lossless fallback");

    await openSettings();
    await until("install command plugin", () => click(".settings-body button", "安装本地插件…"));
    await until("installed disabled", async () => (await view()).installed[0]?.status === "disabled");
    await until("enable command plugin", () => click(".plugin-settings-entry button", "启用"));
    await until("command toolbar visible", () => exists(".plugin-toolbar"));
    await closeSettings();
    const appCommand = appItems("插件").find((item) => item.label === "检查当前标签");
    assert(appCommand, "native application contribution");
    appCommand.click();
    await js(() => document.querySelector(".rail-tab.active").dispatchEvent(new MouseEvent("contextmenu", { button: 2, bubbles: true, cancelable: true })));
    await until("native context menu", () => Boolean(popup));
    assert(popup.items.some(({ label }) => label === "检查此标签"));
    await js(() => window.oab.shell.newTemporaryWindow());
    await until("temporary window", () => BrowserWindow.getAllWindows().length === 2);
    const temp = BrowserWindow.getAllWindows().find((candidate) => candidate.id !== window.id);
    assert.deepEqual(await temp.webContents.executeJavaScript("window.oab.plugins.view()"), { installed: [], toolbar: [], managementAvailable: false });
    temp.close();
    window.focus();
    const run = (tabId = ids[0]) => js((pluginId, tabId) => window.oab.plugins.run({ pluginId, command: "inspect" }, { tabId }), manifest.id, tabId);
    assert.equal((await run("tab-999")).ok, false);
    // The app menu command shares the same bounded runtime and may still be in flight.
    await until("granted tab snapshot is usable", async () => (await run()).ok);
    assert((await run(ids[1])).ok, "pinned tabs are visible through the same atomic API");
    assert((await js((id) => window.oab.plugins.setEnabled(id, false), manifest.id)).ok);
    await until("disable removes commands and toolbar", async () => !await exists(".plugin-toolbar") && appItems("插件").length === 0);
    const uninstall = () => js((id) => window.oab.plugins.uninstall(id), manifest.id);
    assert((await uninstall()).ok);
    assert.deepEqual(JSON.parse(await readFile(catalog, "utf8")), []);

    const fixture = join(profile, "fixture");
    await mkdir(fixture);
    selected = fixture;
    const manifestPath = join(fixture, "plugin.json");
    const entryPath = join(fixture, "main.js");
    const install = () => js(() => window.oab.plugins.install());
    for (const bad of [{ apiVersion: 2 }, { unexpected: true }, { entry: "../main.js" }, { capabilities: ["tabs.layout"] }]) {
      await writeFile(manifestPath, JSON.stringify({ ...manifest, ...bad }));
      assert.equal((await install()).ok, false);
    }
    await writeFile(manifestPath, JSON.stringify(manifest));
    await symlink(join(demo, "main.js"), entryPath);
    assert.equal((await install()).ok, false, "symlinked entry rejected");
    await rm(entryPath);
    await writeFile(entryPath, `({command}) => {
      if ([typeof process, typeof require, typeof fetch, typeof window, typeof oab].some(value => value !== "undefined")) throw new Error("unexpected guest global");
      if (command) while (true) {}
      return { state: null };
    }`);
    assert((await install()).ok);
    assert((await js((id) => window.oab.plugins.setEnabled(id, true), manifest.id)).ok);
    assert.equal((await run()).ok, false);
    await until("runtime failure withdraws contributions", async () => {
      const snapshot = await view();
      return snapshot.installed[0]?.status === "failed" && !snapshot.toolbar.length;
    });
    assert.deepEqual((await readTabs()).map(({ id }) => id).sort(), [...ids].sort());
    assert((await uninstall()).ok);
    console.log("PASS: installed plugin compatibility, commands, menus, window scope and guest isolation");
  } finally {
    Menu.prototype.popup = originalPopup;
    dialog.showOpenDialog = originalDialog;
    for (const window of BrowserWindow.getAllWindows()) window.destroy();
    await rm(profile, { recursive: true, force: true, maxRetries: 3 });
  }
}

main().then(() => { clearTimeout(watchdog); app.exit(0); }).catch((error) => {
  console.error(error);
  clearTimeout(watchdog);
  app.exit(1);
});
