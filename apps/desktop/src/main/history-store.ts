// Browser history (matrix H1): the visits behind the omnibox dropdown (D4) and, later, the
// history page (H2). Stored as one JSON file, newest first, capped FIFO.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface HistoryEntry {
  id: number;
  url: string;
  title: string;
  visitedAt: string;
}

/** Same cap as the task history (PRD §10 decision): keep the newest N, drop the rest. */
const MAX_ENTRIES = 500;
/** Re-visiting the same URL within this window updates the entry instead of adding one. */
const DEDUPE_WINDOW_MS = 30_000;

export class HistoryStore {
  private entries: HistoryEntry[] = [];
  private nextId = 1;
  private loaded = false;

  constructor(private readonly userData: string) {}

  private get file(): string {
    return join(this.userData, "history.json");
  }

  private load(): void {
    if (this.loaded) return;
    this.loaded = true;
    if (!existsSync(this.file)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.file, "utf8")) as { entries?: HistoryEntry[]; nextId?: number };
      this.entries = parsed.entries ?? [];
      this.nextId = parsed.nextId ?? Math.max(0, ...this.entries.map((entry) => entry.id)) + 1;
    } catch {
      // A corrupt history file is not worth crashing the shell over; start empty.
      this.entries = [];
    }
  }

  private persist(): void {
    mkdirSync(this.userData, { recursive: true });
    writeFileSync(this.file, JSON.stringify({ entries: this.entries, nextId: this.nextId }));
  }

  /** Records a visit; called when a page finishes loading (title is final by then). */
  record(url: string, title: string): void {
    if (!/^https?:/i.test(url)) return;
    this.load();
    const now = Date.now();
    const latest = this.entries[0];
    if (latest && latest.url === url && now - Date.parse(latest.visitedAt) < DEDUPE_WINDOW_MS) {
      latest.visitedAt = new Date(now).toISOString();
      if (title) latest.title = title;
      this.persist();
      return;
    }
    this.entries.unshift({ id: this.nextId++, url, title, visitedAt: new Date(now).toISOString() });
    if (this.entries.length > MAX_ENTRIES) this.entries.length = MAX_ENTRIES;
    this.persist();
  }

  /** All entries, newest first (H2 history page). */
  list(): HistoryEntry[] {
    this.load();
    return this.entries;
  }

  /** Newest-first substring match over title and URL (the omnibox dropdown's history rows). */
  search(query: string, limit = 5): HistoryEntry[] {
    this.load();
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    const scored: Array<{ entry: HistoryEntry; score: number }> = [];
    for (const entry of this.entries) {
      const titleHit = entry.title.toLowerCase().indexOf(needle);
      const urlHit = entry.url.toLowerCase().indexOf(needle);
      if (titleHit < 0 && urlHit < 0) continue;
      // Title prefix matches rank highest (Chrome favors typed/short prefixes), then title hits, then URL hits.
      const score = titleHit === 0 ? 3 : titleHit > 0 ? 2 : 1;
      scored.push({ entry, score });
      if (scored.length >= limit * 4) break;
    }
    return scored
      .sort((a, b) => b.score - a.score || Date.parse(b.entry.visitedAt) - Date.parse(a.entry.visitedAt))
      .slice(0, limit)
      .map((row) => row.entry);
  }

  remove(id: number): void {
    this.load();
    const before = this.entries.length;
    this.entries = this.entries.filter((entry) => entry.id !== id);
    if (this.entries.length !== before) this.persist();
  }

  clear(): void {
    this.load();
    this.entries = [];
    this.persist();
  }
}
