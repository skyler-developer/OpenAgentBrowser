// Focused tests for the one-conversation-one-window claim registry: which window holds each
// conversation session file while its agent process keeps the conversation in memory.
// Run: pnpm test

import assert from "node:assert/strict";
import { test } from "node:test";

const { ConversationClaims } = await import("../apps/desktop/src/main/conversation-claims.ts");

test("claim reports whether it created the claim or the window already held it", () => {
  const claims = new ConversationClaims();
  assert.equal(claims.claim("s1.jsonl", 1), "new");
  assert.equal(claims.claim("s1.jsonl", 1), "held", "re-claiming its own file keeps it");
  assert.equal(claims.claim("s2.jsonl", 2), "new", "other files are independent");
});

test("a file one window holds is refused to the others", () => {
  const claims = new ConversationClaims();
  claims.claim("s1.jsonl", 1);
  assert.equal(claims.claim("s1.jsonl", 2), "refused");
  assert.equal(claims.claim("s1.jsonl", 3), "refused");
  assert.equal(claims.claim("s1.jsonl", 1), "held", "the holder keeps it");
});

test("release only lifts the holder's own claim", () => {
  const claims = new ConversationClaims();
  claims.claim("s1.jsonl", 1);
  claims.release("s1.jsonl", 2);
  assert.equal(claims.claim("s1.jsonl", 2), "refused", "another window cannot free it");
  claims.release("s1.jsonl", 1);
  assert.equal(claims.claim("s1.jsonl", 2), "new", "the holder's release frees it");
  claims.release("s1.jsonl", 1);
  assert.equal(claims.claim("s1.jsonl", 3), "refused", "releasing a file another window holds is a no-op");
});

test("releaseWindow lifts every claim of one window and only those", () => {
  const claims = new ConversationClaims();
  claims.claim("a.jsonl", 1);
  claims.claim("b.jsonl", 1);
  claims.claim("c.jsonl", 2);
  claims.releaseWindow(1);
  assert.equal(claims.claim("a.jsonl", 3), "new");
  assert.equal(claims.claim("b.jsonl", 3), "new");
  assert.equal(claims.claim("c.jsonl", 3), "refused", "other windows' claims survive");
});
