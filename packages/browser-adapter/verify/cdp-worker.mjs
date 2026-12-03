// Phase 2 verification, agent side: runs inside an Electron utility process and drives tabs over CDP.
// Started by apps/desktop/verify/main.cjs; not meant to be run directly.
//
// Protocol with the main process (MessagePort):
//   main -> worker  { type: "init", debuggingPort, files }
//   worker -> main  { type: "rpc", id, method, params }      methods: tabs.list | tabs.activate | tabs.create
//   main -> worker  { type: "rpc-result", id, ok, result | error }
//   worker -> main  { type: "done", results: [{ name, ok, detail }] }

import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";

const results = [];
function record(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}  ${detail}`);
}

function connectRpc(port) {
  const pending = new Map();
  let nextId = 1;
  port.on("message", (event) => {
    const msg = event.data;
    if (msg.type === "rpc-result" && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.ok) resolve(msg.result);
      else reject(new Error(msg.error));
    }
  });
  port.start();
  return (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      port.postMessage({ type: "rpc", id, method, params });
    });
}

async function pageByTargetId(context, targetId) {
  for (const page of context.pages()) {
    const session = await context.newCDPSession(page);
    const { targetInfo } = await session.send("Target.getTargetInfo");
    await session.detach();
    if (targetInfo.targetId === targetId) return page;
  }
  return null;
}

async function run(msg, rpc, port) {
  const { debuggingPort, files } = msg;
  const t0 = Date.now();
  const browser = await chromium.connectOverCDP({ endpointURL: `http://127.0.0.1:${debuggingPort}`, noDefaults: true });
  record("connect over CDP", true, `${Date.now() - t0} ms; chromium=${browser.version()}; worker node=${process.versions.node}`);

  const context = browser.contexts()[0];
  record("default context found", Boolean(context), `contexts=${browser.contexts().length}`);

  const tabs = await rpc("tabs.list");
  const a = await pageByTargetId(context, tabs.find((t) => t.id === "tab-1").targetId);
  const b = await pageByTargetId(context, tabs.find((t) => t.id === "tab-2").targetId);
  record("map tab id -> Page via target id", Boolean(a && b), `a="${await a?.title()}" b="${await b?.title()}"`);

  // Regression: connecting must not restyle the shell. Playwright's default media emulation would turn
  // `prefers-color-scheme` to light on every page of the default context, including the shell UI.
  // noDefaults also skips Playwright's focus emulation, which background tabs need for actionability
  // checks (rAF-driven "stable"); the adapter re-enables it per page, so mirror that here.
  for (const page of context.pages()) {
    const session = await context.newCDPSession(page);
    await session.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  }
  const dark = await a.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches);
  const reduced = await a.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
  record("connect leaves prefers-color-scheme alone", dark === msg.dark, `page dark=${dark}; shell dark=${msg.dark}`);
  record("connect leaves prefers-reduced-motion alone", reduced === msg.reducedMotion, `page reduce=${reduced}; shell reduce=${msg.reducedMotion}`);

  // Drive each tab, then prove they did not interfere.
  await a.fill("#name", "Alice");
  await a.click("#submit");
  await b.fill("#name", "Bob");
  await b.click("#submit");
  const aText = await a.textContent("#result");
  const bText = await b.textContent("#result");
  record("navigate / fill / click per tab", aText === "Hello, Alice" && bText === "Hello, Bob", `a="${aText}" b="${bText}"`);

  record("act on a non-active tab", (await b.inputValue("#name")) === "Bob", `tab-2 input="${await b.inputValue("#name")}"; tab-1 still="${await a.inputValue("#name")}" (active tab is tab-1)`);

  const shotA = join(tmpdir(), "oab-tab-a.png");
  await a.screenshot({ path: shotA });
  record("screenshot", true, shotA);

  // A tab opened later by the main process must show up here.
  const newPage = new Promise((resolve) => context.once("page", resolve));
  const created = await rpc("tabs.create", { file: files.a });
  const page = await newPage;
  const laterSession = await context.newCDPSession(page);
  await laterSession.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await page.waitForLoadState("load");
  const later = await pageByTargetId(context, created.targetId);
  record("tab opened later is visible", Boolean(later), `created=${created.id}; targetId match=${Boolean(later)}; pages=${context.pages().length}`);

  await browser.close().catch(() => {});
  port.postMessage({ type: "done", results });
}

process.parentPort.on("message", async (event) => {
  const msg = event.data;
  if (msg.type !== "init") return;
  const [port] = event.ports;
  try {
    await run(msg, connectRpc(port), port);
  } catch (error) {
    record("worker crashed", false, String(error?.stack ?? error));
    port.postMessage({ type: "done", results });
  }
});
