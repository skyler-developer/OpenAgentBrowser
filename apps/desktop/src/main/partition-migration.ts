// The persistent partition is named after the product identifier (ADR 0023). A profile created
// before the identifier changed keeps its logins, storage and installed extensions: on the first
// launch with the new name, the partition directory moves to its current name. Electron resolves
// `persist:<name>` to <userData>/Partitions/<name>, so the move must precede any session use.
// Electron-free so node:test can drive it.

import { existsSync, mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";

/** Directory name of the main partition while the product identifier was still `oab`. */
const LEGACY_MAIN_PARTITION_DIR = "oab-main";

/** Moves the pre-rename partition directory to the name `partition` resolves to. Does nothing
 * when the current directory already exists (the profile was migrated or created with the new
 * name) or when no pre-rename profile is present. */
export function migrateMainPartition(userData: string, partition: string): void {
  const partitionsDir = join(userData, "Partitions");
  const current = join(partitionsDir, partition.replace(/^persist:/u, ""));
  const legacy = join(partitionsDir, LEGACY_MAIN_PARTITION_DIR);
  if (existsSync(current) || !existsSync(legacy)) return;
  mkdirSync(partitionsDir, { recursive: true });
  renameSync(legacy, current);
}
