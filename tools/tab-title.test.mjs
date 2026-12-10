// Tab inventory title timeout tests: a stalled page.title() must degrade to "" within the deadline
// instead of blocking the serialized REPL queue (regression guard for the 93.8s list_tabs stall,
// 2026-12-11 evaluation case c29). Run: pnpm test

import assert from "node:assert/strict";
import { register } from "node:module";
import { test } from "node:test";

register("./ts-resolve.mjs", import.meta.url);
const { tabTitle } = await import("../packages/agent-core/src/tab-title.ts");

/** Minimal Page stand-in: only title() is used. */
function fakePage(titleImpl) {
  return { title: titleImpl };
}

test("a fast title passes through unchanged", async () => {
  const page = fakePage(async () => "Example Domain");
  assert.equal(await tabTitle(page, 200), "Example Domain");
});

test("a stalled title degrades to an empty string within the deadline", async () => {
  const page = fakePage(() => new Promise(() => {}));
  const start = Date.now();
  assert.equal(await tabTitle(page, 200), "");
  assert.ok(Date.now() - start < 1000, "the deadline must bound the wait");
});

test("a rejected title degrades to an empty string", async () => {
  const page = fakePage(async () => {
    throw new Error("Target closed");
  });
  assert.equal(await tabTitle(page, 200), "");
});

test("a late-arriving title after the deadline is ignored", async () => {
  // After the timeout wins, the original title() may still resolve later; that late value must not
  // replace the already-settled "" (a one-shot degraded title, not a flip-flop).
  let lateResolve;
  const page = fakePage(() => new Promise((resolve) => { lateResolve = resolve; }));
  const pending = tabTitle(page, 50).then((value) => {
    assert.equal(value, "");
    return value;
  });
  await new Promise((resolve) => setTimeout(resolve, 80));
  lateResolve("late");
  assert.equal(await pending, "");
});
