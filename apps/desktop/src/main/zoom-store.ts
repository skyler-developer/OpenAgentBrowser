// Per-site zoom memory (matrix E3). Chrome remembers zoom per origin across restarts; Electron
// only offers per-WebContents zoom levels, so the shell keeps the map itself.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export class ZoomStore {
  private readonly levels = new Map<string, number>();
  private loaded = false;

  constructor(private readonly userData: string) {}

  private get file(): string {
    return join(this.userData, "zoom.json");
  }

  private load(): void {
    if (this.loaded) return;
    this.loaded = true;
    if (!existsSync(this.file)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.file, "utf8")) as Record<string, number>;
      for (const [host, level] of Object.entries(parsed)) {
        if (typeof level === "number" && level !== 0) this.levels.set(host, level);
      }
    } catch {
      // A corrupt zoom file only costs the memory; start fresh.
    }
  }

  get(host: string): number {
    this.load();
    return this.levels.get(host) ?? 0;
  }

  set(host: string, level: number): void {
    this.load();
    if (level === 0) this.levels.delete(host);
    else this.levels.set(host, level);
    mkdirSync(this.userData, { recursive: true });
    writeFileSync(this.file, JSON.stringify(Object.fromEntries(this.levels)));
  }
}
