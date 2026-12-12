// Focused tests for the network log's redaction boundary and the shell-side settlement of a
// browser-receipt journal left nonterminal by a killed agent process.
// Run: pnpm test

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { register } from "node:module";

// agent-core/desktop sources use .js specifiers for their .ts files; plain Node needs the hook.
register("./ts-resolve.mjs", import.meta.url);

const { redactUrl } = await import("../apps/desktop/src/main/redact.ts");
const { settleOrphanedJournal } = await import("../packages/agent-core/src/browser-repl.ts");

test("redactUrl masks secret query values and strips authority userinfo", () => {
  assert.equal(redactUrl("https://user:pass@example.com/x?token=abc&ok=1"), "https://example.com/x?token=***&ok=1");
  assert.equal(redactUrl("https://example.com/plain"), "https://example.com/plain", "a URL without secrets is kept as sent");
  // The regex fallback (unparseable URL) still masks secret-looking parameters.
  assert.match(redactUrl("not a url ?token=xyz"), /token=\*+/);
});

test("settleOrphanedJournal gives nonterminal entries an uncertain result and leaves the rest alone", () => {
  const dir = mkdtempSync(join(tmpdir(), "pibrowser-journal-"));
  try {
    const file = join(dir, "browser-receipts.jsonl");
    const terminal = { id: "done", fingerprint: "f1", at: "2026-12-11T00:00:00.000Z", result: { status: "ok", issues: [], outcome: {}, recovery: {} } };
    const running = { id: "stuck", fingerprint: "f2", at: "2026-12-11T00:00:01.000Z", phase: "running" };
    const malformed = "{not json";
    writeFileSync(file, `${JSON.stringify(terminal)}\n${JSON.stringify(running)}\n${malformed}\n`);
    settleOrphanedJournal(dir);
    const lines = readFileSync(file, "utf8").trimEnd().split("\n");
    assert.equal(lines.length, 4, "only the nonterminal entry gains a line");
    assert.equal(lines[0], JSON.stringify(terminal), "a settled entry is untouched");
    const settled = JSON.parse(lines[3]);
    assert.equal(settled.id, "stuck");
    assert.equal(settled.result.status, "uncertain");
    assert.equal(settled.result.recovery.cancellation.source, "transport_closed");
    // Running it again is a no-op: every entry now carries a result.
    settleOrphanedJournal(dir);
    assert.equal(readFileSync(file, "utf8").trimEnd().split("\n").length, 4);
    // A directory without a journal is skipped silently.
    settleOrphanedJournal(join(dir, "missing"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
