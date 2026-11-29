// Bookmarks (matrix H4/H5): a flat list persisted to userData, no folders (scope decision).

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BookmarkEntry } from "../shared/ipc";

export class BookmarkStore {
  private entries: BookmarkEntry[] = [];
  private nextId = 1;
  private loaded = false;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly userData: string) {}

  private get file(): string {
    return join(this.userData, "bookmarks.json");
  }

  private load(): void {
    if (this.loaded) return;
    this.loaded = true;
    if (!existsSync(this.file)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.file, "utf8")) as { entries?: BookmarkEntry[]; nextId?: number };
      // Files written before `favicon` existed have no icon; the bar falls back to /favicon.ico.
      this.entries = (parsed.entries ?? []).map((entry) => ({ ...entry, favicon: entry.favicon ?? null }));
      this.nextId = parsed.nextId ?? Math.max(0, ...this.entries.map((entry) => entry.id)) + 1;
    } catch {
      this.entries = [];
    }
  }

  private persist(): void {
    mkdirSync(this.userData, { recursive: true });
    writeFileSync(this.file, JSON.stringify({ entries: this.entries, nextId: this.nextId }));
    for (const listener of this.listeners) listener();
  }

  list(): BookmarkEntry[] {
    this.load();
    return this.entries;
  }

  /** Adds a bookmark; adding the same URL twice updates the title and icon instead of duplicating. */
  add(title: string, url: string, favicon: string | null = null): void {
    this.load();
    const existing = this.entries.find((entry) => entry.url === url);
    if (existing) {
      existing.title = title;
      if (favicon) existing.favicon = favicon;
      this.persist();
      return;
    }
    this.entries.push({ id: this.nextId++, title: title || url, url, favicon, createdAt: new Date().toISOString() });
    this.persist();
  }

  remove(id: number): void {
    this.load();
    const before = this.entries.length;
    this.entries = this.entries.filter((entry) => entry.id !== id);
    if (this.entries.length !== before) this.persist();
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
