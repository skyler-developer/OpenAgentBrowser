// Checks that 继续对话 in the history drawer replays the stored conversation into the agent panel.
// Prerequisites: `pnpm build && pnpm dev` running, so the debug port file exists.
//
//   node packages/agent-core/verify/replay-check.mjs [debugPort]

import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const pw = await import(createRequire(require.resolve("@oab/browser-adapter")).resolve("playwright"));
const chromium = pw.chromium ?? pw.default.chromium;

const portFile = join(homedir(), "Library", "Application Support", "@oab", "desktop", "debug-port");
const port = /^\d+$/.test(process.argv[2] ?? "") ? process.argv[2] : existsSync(portFile) ? readFileSync(portFile, "utf8").trim() : undefined;
if (!port) throw new Error("usage: replay-check.mjs [debugPort] (or start the shell first)");

const browser = await chromium.connectOverCDP({ endpointURL: `http://127.0.0.1:${port}` });
const ctx = browser.contexts()[0];
const ui = ctx.pages().find((p) => /localhost:517\d/.test(p.url()));
if (!ui) throw new Error(`shell UI page not found; pages: ${ctx.pages().map((p) => p.url()).join(", ")}`);

// Fresh renderer: HMR keeps stale component state that would hide the bug.
await ui.reload();
await ui.waitForTimeout(2000);

const tasks = () => ui.evaluate(() => window.oab.history.list());
if (!(await tasks()).some((task) => task.sessionFile)) {
  await ui.fill(".agent-input input", "看看当前有哪些标签页。");
  await ui.keyboard.press("Enter");
  await ui.waitForFunction(() => document.querySelectorAll(".entry.result").length > 0, null, { timeout: 180_000 });
  await ui.waitForTimeout(1500);
}
// Prefer a task that actually has tool calls and messages, so the replay assertions are meaningful.
const detail = await ui.evaluate(async () => {
  const scored = [];
  for (const task of (await window.oab.history.list()).filter((t) => t.sessionFile)) {
    const detail = await window.oab.history.get(task.id);
    const tools = detail.events.filter((e) => e.kind === "tool" && e.phase === "end").length;
    const messages = detail.events.filter((e) => e.kind === "message").length;
    if (tools > 0 && messages > 0) scored.push({ detail, score: tools * 2 + messages });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored[0]?.detail ?? null;
});
if (!detail) throw new Error("no stored task with tool calls and messages");
const target = { id: detail.id, sessionFile: detail.sessionFile };
console.log(`task ${target.id}: ${detail.events.length} events, outcome=${detail.outcome}, tools=${detail.events.filter((e) => e.kind === "tool" && e.phase === "end").length}`);

// Picking a task is the only click: no 继续对话 button exists any more.
if (await ui.$(".history-continue")) throw new Error("stale 继续对话 button still rendered");
await ui.click('button[title="历史"]');
await ui.waitForSelector(".history-item", { timeout: 5000 });
await ui.screenshot({ path: "/tmp/oab-history-list.png" });
await ui.click(`.history-item:nth-of-type(${(await tasks()).findIndex((task) => task.id === target.id) + 1})`);
await ui.waitForTimeout(900);

const counts = await ui.evaluate(() => {
  const log = document.querySelector(".agent-log");
  const q = (selector) => document.querySelectorAll(`.agent-log ${selector}`).length;
  return {
    user: q(".entry.user"),
    agent: q(".entry.agent"),
    tool: q(".entry.tool"),
    mode: q(".entry.mode"),
    result: q(".entry.result"),
    groups: q(".tool-group"),
    files: q(".file-card"),
    // Rows squeezed below their content would paint over the next row (see the .agent class
    // collision that collapsed every assistant message to zero height).
    squeezed: [...document.querySelectorAll(".agent-log .entry")].filter((e) => e.scrollHeight - e.clientHeight > 4).length,
    modeTexts: [...document.querySelectorAll(".agent-log .entry.mode")].map((e) => e.textContent.trim()),
    userText: document.querySelector(".agent-log .entry.user")?.textContent.trim() ?? "",
    horizontalOverflow: log.scrollWidth > log.clientWidth + 1,
    drawerClosed: document.querySelector(".history") === null,
    composerFocused: document.activeElement === document.querySelector(".agent-input input"),
  };
});

const scroll = await ui.evaluate(() => {
  const log = document.querySelector(".agent-log");
  return { atBottom: log.scrollHeight - log.scrollTop - log.clientHeight < 8, scrollHeight: log.scrollHeight };
});
await ui.screenshot({ path: "/tmp/oab-replay-collapsed.png" });

// Expand the first tool group to confirm the replayed rows still carry their details.
let detailLength = 0;
const head = await ui.$(".agent-log .tool-group-head");
if (head) {
  await head.click();
  await ui.waitForTimeout(200);
  detailLength = await ui.evaluate(() => Math.max(0, ...[...document.querySelectorAll(".agent-log .tool-detail")].map((e) => e.textContent.trim().length)));
}

await ui.screenshot({ path: "/tmp/oab-replay.png" });

// The next prompt must continue the replayed session rather than starting a new one.
const resultsBefore = counts.result;
await ui.fill(".agent-input input", "只回复一个数字：1。不要调用任何工具。");
await ui.keyboard.press("Enter");
await ui.waitForFunction((n) => document.querySelectorAll(".agent-log .entry.result").length > n, resultsBefore, { timeout: 180_000 });
const replied = await ui.evaluate(() => document.querySelectorAll(".agent-log .entry.result").length);
console.log(JSON.stringify({ ...counts, scroll, detailLength, resultsAfterFollowUp: replied }, null, 2));

const ok =
  counts.user === 1 &&
  counts.agent > 0 &&
  counts.mode === 1 &&
  // A replayed history ends on the conversation: no closing result row, no 「已进入该会话」 note.
  counts.result === 0 &&
  !counts.modeTexts.some((text) => text.includes("已进入该会话")) &&
  counts.userText === detail.text &&
  counts.squeezed === 0 &&
  !counts.horizontalOverflow &&
  counts.drawerClosed &&
  counts.composerFocused &&
  detailLength > 0 &&
  scroll.atBottom &&
  replied > resultsBefore;
console.log(ok ? "PASS" : "FAIL");
process.exit(ok ? 0 : 1);
