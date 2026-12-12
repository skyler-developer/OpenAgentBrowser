// Focused tests for fork-session.ts (ExecPlan 2026-12-06): a whole-file fork copies every entry, a
// turn-indexed fork keeps only the branch prefix that ends that user turn, the source file is never
// modified, and out-of-range/missing inputs fail with actionable messages. Run with: pnpm test

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { register } from "node:module";

// agent-core sources use .js specifiers for their .ts files; plain Node needs the hook.
register("./ts-resolve.mjs", import.meta.url);

const { forkSessionFile, SessionManager } = await import("../packages/agent-core/src/fork-session.ts");

/** A session file with `turns` user/assistant round trips, each reply one message. */
function seedSession(dir, turns) {
  const cwd = mkdtempSync(join(tmpdir(), "pibrowser-fork-cwd-"));
  const manager = SessionManager.create(cwd, dir);
  for (const [user, reply] of turns) {
    manager.appendMessage({ role: "user", content: [{ type: "text", text: user }] });
    manager.appendMessage({ role: "assistant", content: [{ type: "text", text: reply }] });
  }
  return { file: manager.getSessionFile(), cwd };
}

const readLines = (file) => readFileSync(file, "utf8").split("\n").filter(Boolean).length;

test("a whole-file fork copies every entry and reopens as a session", () => {
  const dir = mkdtempSync(join(tmpdir(), "pibrowser-fork-"));
  try {
    const { file, cwd } = seedSession(dir, [["一", "答一"], ["二", "答二"]]);
    const before = readLines(file);
    const forked = forkSessionFile({ sourceFile: file, sessionDir: dir, cwd });
    assert.ok(forked.sessionFile !== file, "the fork is a new file");
    assert.equal(readLines(forked.sessionFile), before, "header + every entry are copied");
    const reopened = SessionManager.open(forked.sessionFile, dir, cwd);
    assert.equal(reopened.buildSessionContext().messages.length, 4, "the fork carries both turns of context");
    assert.deepEqual(
      { sourceTurns: forked.sourceTurns, forkedTurns: forked.forkedTurns },
      { sourceTurns: 2, forkedTurns: 2 },
      "the turn counts the shell cross-checks match the source branch",
    );
    assert.equal(readLines(file), before, "the source file is unchanged");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a turn-indexed fork keeps only the prefix that ends that turn", () => {
  const dir = mkdtempSync(join(tmpdir(), "pibrowser-fork-"));
  try {
    const { file, cwd } = seedSession(dir, [["一", "答一"], ["二", "答二"], ["三", "答三"]]);
    const forked = forkSessionFile({ sourceFile: file, sessionDir: dir, cwd, turnIndex: 2 });
    const reopened = SessionManager.open(forked.sessionFile, dir, cwd);
    const texts = reopened.buildSessionContext().messages.map((m) => m.content?.[0]?.text);
    assert.deepEqual(texts, ["一", "答一", "二", "答二"], "turn 3 is cut, turns 1-2 are kept whole");
    assert.deepEqual(
      { sourceTurns: forked.sourceTurns, forkedTurns: forked.forkedTurns },
      { sourceTurns: 3, forkedTurns: 2 },
      "the fork reports how many turns it kept",
    );
    assert.equal(SessionManager.open(file, dir, cwd).buildSessionContext().messages.length, 6, "the source keeps all three turns");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("forking from the last turn keeps the whole active branch", () => {
  const dir = mkdtempSync(join(tmpdir(), "pibrowser-fork-"));
  try {
    const { file, cwd } = seedSession(dir, [["一", "答一"]]);
    const forked = forkSessionFile({ sourceFile: file, sessionDir: dir, cwd, turnIndex: 1 });
    const texts = SessionManager.open(forked.sessionFile, dir, cwd).buildSessionContext().messages.map((m) => m.content?.[0]?.text);
    assert.deepEqual(texts, ["一", "答一"]);
    assert.equal(forked.forkedTurns, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an out-of-range turn index and a missing source fail with actionable messages", () => {
  const dir = mkdtempSync(join(tmpdir(), "pibrowser-fork-"));
  try {
    const { file, cwd } = seedSession(dir, [["一", "答一"]]);
    assert.throws(() => forkSessionFile({ sourceFile: file, sessionDir: dir, cwd, turnIndex: 5 }), /只有 1 轮/);
    assert.throws(() => forkSessionFile({ sourceFile: join(dir, "missing.jsonl"), sessionDir: dir, cwd }), /已不存在/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
