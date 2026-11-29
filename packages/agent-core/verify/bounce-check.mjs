// Checks the conversation log's rubber band: a wheel past either end drags the rows and they settle back.
//
//   node packages/agent-core/verify/bounce-check.mjs [debugPort]

import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const pw = await import(createRequire(require.resolve("@oab/browser-adapter")).resolve("playwright"));
const chromium = pw.chromium ?? pw.default.chromium;

const portFile = join(homedir(), "Library", "Application Support", "@oab", "desktop", "debug-port");
const port = /^\d+$/.test(process.argv[2] ?? "") ? process.argv[2] : existsSync(portFile) ? readFileSync(portFile, "utf8").trim() : undefined;
if (!port) throw new Error("usage: bounce-check.mjs [debugPort] (or start the shell first)");

const browser = await chromium.connectOverCDP({ endpointURL: `http://127.0.0.1:${port}` });
const ctx = browser.contexts()[0];
const ui = ctx.pages().find((p) => /localhost:517\d/.test(p.url()));
if (!ui) throw new Error(`shell UI page not found; pages: ${ctx.pages().map((p) => p.url()).join(", ")}`);
await ui.reload();
await ui.waitForTimeout(2000);

// Open the busiest stored task so the log is long enough to scroll.
const target = await ui.evaluate(async () => {
  let best;
  for (const task of (await window.oab.history.list()).filter((t) => t.sessionFile)) {
    const detail = await window.oab.history.get(task.id);
    if (detail.events.length > 50 && (!best || detail.events.length > best.score)) best = { score: detail.events.length, id: task.id };
  }
  return best;
});
if (!target) throw new Error("no stored task long enough to scroll");
const index = (await ui.evaluate(() => window.oab.history.list())).findIndex((task) => task.id === target.id) + 1;
await ui.click('button[title="历史"]');
await ui.waitForSelector(".history-item", { timeout: 5000 });
await ui.click(`.history-item:nth-of-type(${index})`);
await ui.waitForTimeout(900);

const log = await ui.$(".agent-log");
const box = await log.boundingBox();
if (!box) throw new Error("agent log not laid out");
await ui.mouse.move(box.x + box.width / 2, box.y + box.height / 2);

const read = () =>
  ui.evaluate(() => {
    const node = document.querySelector(".agent-log");
    return {
      elastic: node ? getComputedStyle(node).getPropertyValue("--elastic").trim() : "",
      translate: node ? getComputedStyle(node).translate : "",
      settling: node?.dataset.elastic ?? "",
      scrollTop: Math.round(node?.scrollTop ?? -1),
      max: Math.round((node?.scrollHeight ?? 0) - (node?.clientHeight ?? 0)),
    };
  });

// Top edge: wheel up, rows should lag downward (negative offset), then return to 0 in place.
await ui.evaluate(() => document.querySelector(".agent-log").scrollTo({ top: 0 }));
await ui.waitForTimeout(120);
await ui.mouse.wheel(0, -300);
const topPointer = await read();
await ui.screenshot({ path: "/tmp/oab-bounce-top.png" });
await ui.waitForTimeout(600);
const topSettled = await read();

// Bottom edge: wheel down, rows should lead upward (positive offset), then return to 0.
await ui.evaluate(() => {
  const node = document.querySelector(".agent-log");
  node.scrollTo({ top: node.scrollHeight });
});
await ui.waitForTimeout(200);
const beforeBottom = await read();
await ui.mouse.wheel(0, 300);
const bottomPointer = await read();
await ui.screenshot({ path: "/tmp/oab-bounce-bottom.png" });
await ui.waitForTimeout(600);
const bottomSettled = await read();

// An inward wheel at an edge must not bounce.
await ui.mouse.wheel(0, -120);
const inward = await read();
await ui.waitForTimeout(500);

await ui.screenshot({ path: "/tmp/oab-bounce-settled.png" });
console.log(JSON.stringify({ topPointer, topSettled, beforeBottom, bottomPointer, bottomSettled, inward }, null, 2));

// The rows follow the gesture: positive offset (moved down) at the top, negative (moved up) at the bottom.
const sign = (value) => Math.sign(parseFloat(value));
const ok =
  sign(topPointer.elastic) === 1 &&
  sign(topPointer.translate.split(" ").pop()) === 1 &&
  topPointer.settling === "" &&
  topSettled.elastic === "0px" &&
  topSettled.scrollTop === 0 &&
  sign(bottomPointer.elastic) === -1 &&
  bottomSettled.elastic === "0px" &&
  bottomPointer.scrollTop === beforeBottom.scrollTop &&
  // A bounce must not inflate the scroll height, or the offset would snap on settle.
  topPointer.max === topSettled.max &&
  bottomSettled.max === bottomPointer.max &&
  inward.elastic === "0px";
console.log(ok ? "PASS" : "FAIL");
process.exit(ok ? 0 : 1);
