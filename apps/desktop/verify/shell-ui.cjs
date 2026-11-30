// Verify the built desktop shell in Electron with a disposable profile and local pages.
const assert = require("node:assert/strict");
const { mkdtemp, mkdir, rm, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { app, BrowserWindow, Menu, nativeTheme } = require("electron");

async function until(label, predicate) {
  const end = Date.now() + 5000;
  while (Date.now() < end) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  assert.fail(`timed out: ${label}`);
}

async function main() {
  const profile = await mkdtemp(join(tmpdir(), "oab-shell-ui-"));
  const sourceTheme = nativeTheme.themeSource;
  app.on("before-quit", (event) => event.preventDefault());
  try {
    app.setPath("userData", profile);
    const workspaceDir = join(profile, "workspace");
    await mkdir(workspaceDir);
    await writeFile(join(profile, "settings.json"), JSON.stringify({ workspaceDir }));
    await import("../out/main/index.js");
    await until("browser shell", () => BrowserWindow.getAllWindows().length > 0);
    const window = BrowserWindow.getAllWindows()[0];
    const js = (fn, ...args) => window.webContents.executeJavaScript(`(${fn})(...${JSON.stringify(args)})`);
    await until("shell ready", () => js(() => Boolean(document.querySelector(".strip-tab.active"))).catch(() => false));
    await js(() => window.oab.tabs.create());
    await until("two shell tabs", () => js(() => document.querySelectorAll(".strip-tab").length === 2));
    await verifyShellUi(window, js);
  } finally {
    nativeTheme.themeSource = sourceTheme;
    for (const window of BrowserWindow.getAllWindows()) window.destroy();
    await rm(profile, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function verifyShellUi(window, js) {
  const appItems = (label) => Menu.getApplicationMenu().items.find((item) => item.label === label)?.submenu?.items ?? [];
  const click = (selector) => js((selector) => document.querySelector(selector).click(), selector);
  const focus = (selector) => js((selector) => document.querySelector(selector).focus(), selector);
  const focused = (selector) => js((selector) => document.activeElement?.matches(selector), selector);
  const key = (key, extra = {}) => js((key, extra) => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...extra })), key, extra);

  const search = '.agent-head button[aria-label="搜索对话"]';
  await click(search);
  await until("Agent search focus", () => focused(".agent-search input"));
  await key("Escape");
  await until("Agent search returns focus", () => focused(search));
  const history = '.agent-head button[aria-label="历史会话"]';
  await until("history trigger ready", () => js((selector) => Boolean(document.querySelector(`${selector}:enabled`)), history));
  await click(history);
  await until("history drawer opens", () => js(() => Boolean(document.querySelector(".history-head button"))));
  assert(await js(() => document.querySelector(".agent-panel").inert), "the history drawer makes the underlying Agent panel inert");
  await until("history drawer takes focus", () => focused(".history-head button"));
  await key("Escape");
  await until("history drawer returns focus", () => focused(history));

  await focus(".omnibox input");
  const active = await js(async () => (await window.oab.tabs.list()).find((tab) => tab.active).id);
  await key("Tab", { ctrlKey: true });
  await until("keyboard tab switch", () => js(async (id) => (await window.oab.tabs.list()).find((tab) => tab.active).id !== id, active));
  assert(await focused(".omnibox input"), "tab switching preserves address focus");

  const views = window.contentView.children.filter((child) => child.webContents && child.webContents !== window.webContents);
  await Promise.all(views.map((view) => view.webContents.loadFile(join(__dirname, "pages", "tab-a.html"))));
  await until("active native view", () => views.some((view) => view.getVisible()));
  const page = views.find((view) => view.getVisible());
  const settings = 'button[title="设置"]';
  const verticalTabs = () => appItems("View").find((item) => item.label === "Show Vertical Tabs");
  const bookmarksBar = () => appItems("Bookmarks").find((item) => item.label === "Show Bookmarks Bar");
  for (const vertical of [false, true]) {
    const layout = vertical ? "vertical" : "horizontal";
    if (verticalTabs().checked !== vertical) verticalTabs().click();
    await until(`${layout} tab layout`, () => js((vertical) => Boolean(document.querySelector(vertical ? ".rail" : ".tabstrip")), vertical));
    for (const bookmarks of [false, true]) {
      if (bookmarksBar().checked !== bookmarks) bookmarksBar().click();
      await until(`bookmarks bar ${bookmarks}`, () => js((shown) => Boolean(document.querySelector(".bookmarks-bar")) === shown, bookmarks));
      for (const theme of ["light", "dark"]) {
        nativeTheme.themeSource = theme;
        await until(`${theme} color scheme`, () => js((theme) => matchMedia(`(prefers-color-scheme: ${theme})`).matches, theme));
        for (const width of [280, 360, 560]) {
          window.setContentSize(width === 560 ? 930 : 1180, 690);
          await js((width) => window.oab.shell.setPanelWidth(width), width);
          await until(`${layout}, bookmarks ${bookmarks}, ${theme}: sidebar ${width} and native alignment`, async () => {
            const shell = await js(() => {
              const sidebar = document.querySelector(".sidebar").getBoundingClientRect();
              const header = document.querySelector(".topbar").getBoundingClientRect();
              const bookmarks = document.querySelector(".bookmarks-bar")?.getBoundingClientRect();
              const composer = document.querySelector(".agent-composer");
              return {
                width: sidebar.width,
                left: sidebar.left,
                pageLeft: header.left,
                pageTop: bookmarks?.bottom ?? header.bottom,
                address: document.querySelector(".omnibox input").getBoundingClientRect().width,
                composerFits: composer.scrollWidth <= composer.clientWidth,
              };
            });
            const bounds = page.getBounds();
            return shell.width === width && bounds.x === shell.pageLeft && bounds.y === shell.pageTop &&
              bounds.x + bounds.width === shell.left && shell.address >= 100 && shell.composerFits;
          });
        }
        await click(settings);
        await until("settings focus and native view hidden", async () => !page.getVisible() && await focused('button[aria-label="Close settings"]'));
        await key("Escape");
        await until("settings Escape restores view and focus", async () => page.getVisible() && await focused(settings));
      }
    }
  }
  await focus(".panel-resizer");
  await key("Home");
  await until("keyboard resize to 280", () => js(() => document.querySelector(".panel-resizer").getAttribute("aria-valuenow") === "280"));
  await click(".downloads-indicator");
  await until("download surface", async () => !page.getVisible() && await focused('button[aria-label="Close downloads"]'));
  await key("Escape");
  await until("downloads restores focus", async () => page.getVisible() && await focused(".downloads-indicator"));

  appItems("Edit").find((item) => item.label === "Find").submenu.items.find((item) => item.label === "Find…").click();
  await until("find is focused", () => focused(".findbar input"));
  assert(await js((y) => document.querySelector(".findbar").getBoundingClientRect().bottom <= y, page.getBounds().y), "find bar stays outside the native view");
  await key("Escape", { isComposing: true });
  assert(await focused(".findbar input"), "IME Escape does not close Find");
  await key("Escape");
  await until("Find Escape restores focus", () => focused(".downloads-indicator"));

  window.webContents.debugger.attach("1.3");
  try {
    await window.webContents.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await until("reduced motion tokens", () => js(() => ["--motion-fast", "--motion-pop", "--motion-panel"].every((token) => getComputedStyle(document.documentElement).getPropertyValue(token).trim() === "0ms")));
  } finally { window.webContents.debugger.detach(); }
  console.log("PASS: shell focus, keyboard tab switch and resize, light/dark, both tab layouts, bookmarks bar, sidebar 280/360/560, native view alignment and visibility, downloads, Find IME guard and reduced motion");
}

const watchdog = setTimeout(() => { console.error("shell UI verification timed out"); app.exit(1); }, 45_000);
main().then(() => { clearTimeout(watchdog); app.exit(0); }).catch((error) => {
  console.error(error);
  clearTimeout(watchdog);
  app.exit(1);
});
