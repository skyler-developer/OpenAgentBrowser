// The persistent partition keeps its profile when the product identifier changes: the pre-rename
// directory moves to the current name once, and a profile that never used the old name or already
// has both directories is left alone. Run with: pnpm test

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { register } from "node:module";
import { test } from "node:test";

register("./ts-resolve.mjs", import.meta.url);
const { migrateMainPartition } = await import("../apps/desktop/src/main/partition-migration.ts");

const PARTITION = "persist:pibrowser-main";

/** A fresh userData directory, optionally holding a pre-rename partition with one file. */
function profile(legacyName) {
  const userData = mkdtempSync(join(tmpdir(), "pibrowser-partition-"));
  if (!legacyName) return userData;
  const legacy = join(userData, "Partitions", legacyName);
  mkdirSync(legacy, { recursive: true });
  writeFileSync(join(legacy, "Cookies"), "profile data");
  return userData;
}

test("a pre-rename profile moves to the current partition name with its contents", () => {
  const userData = profile("oab-main");
  migrateMainPartition(userData, PARTITION);
  const current = join(userData, "Partitions", "pibrowser-main");
  assert.equal(existsSync(join(userData, "Partitions", "oab-main")), false);
  assert.equal(existsSync(join(current, "Cookies")), true);
  // A later launch finds the current directory and has nothing to move.
  migrateMainPartition(userData, PARTITION);
  assert.equal(existsSync(join(current, "Cookies")), true);
});

test("a profile without a pre-rename partition is left alone", () => {
  const userData = profile();
  migrateMainPartition(userData, PARTITION);
  assert.equal(existsSync(join(userData, "Partitions")), false);
});

test("a profile that already has the current partition keeps both directories as they are", () => {
  const userData = profile("oab-main");
  const current = join(userData, "Partitions", "pibrowser-main");
  mkdirSync(current, { recursive: true });
  writeFileSync(join(current, "Preferences"), "{}");
  migrateMainPartition(userData, PARTITION);
  // The current profile wins; the older directory is neither merged nor deleted.
  assert.equal(existsSync(join(current, "Preferences")), true);
  assert.equal(existsSync(join(userData, "Partitions", "oab-main", "Cookies")), true);
});
