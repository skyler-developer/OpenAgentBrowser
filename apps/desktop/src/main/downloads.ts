// Download tracking (matrix H6): wraps DownloadItems into plain rows the renderer can show.
// Electron has no download UI at all, so the bubble and the Cmd-Shift-J list read from here.

import { app, type Session } from "electron";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { DownloadEntry, DownloadState } from "../shared/ipc";

const MAX_ROWS = 50;

export class DownloadManager {
  private readonly rows = new Map<number, DownloadEntry>();
  private readonly items = new Map<number, Electron.DownloadItem>();
  private nextId = 1;
  private readonly listeners = new Set<() => void>();

  /** Attaches to a session; call for every session the app creates (main and temporary windows). */
  attach(session: Session): void {
    session.on("will-download", (_event, item: Electron.DownloadItem) => {
      const id = this.nextId++;
      const row: DownloadEntry = {
        id,
        filename: item.getFilename(),
        url: item.getURL(),
        state: "progressing",
        receivedBytes: 0,
        totalBytes: item.getTotalBytes(),
        savePath: "",
        startedAt: new Date().toISOString(),
      };
      // The system Downloads folder, like Chrome's default. getPath follows the OS redirect (OneDrive,
      // localised folder names) instead of assuming ~/Downloads exists.
      const downloadDir = app.getPath("downloads");
      mkdirSync(downloadDir, { recursive: true });
      // Avoid clobbering: Electron appends " (1)" itself when the path exists at save time.
      let target = join(downloadDir, row.filename);
      for (let n = 1; existsSync(target); n++) target = join(downloadDir, `${row.filename.replace(/(\.[^.]*)?$/, "")} (${n})$1`);
      item.setSavePath(target);
      row.savePath = target;
      this.rows.set(id, row);
      this.items.set(id, item);
      const update = () => {
        row.receivedBytes = item.getReceivedBytes();
        row.totalBytes = item.getTotalBytes();
        row.state = stateOf(item);
        this.notify();
      };
      item.on("updated", update);
      item.once("done", (_e, state) => {
        row.state = state === "completed" ? "completed" : state === "cancelled" ? "cancelled" : "interrupted";
        row.savePath = item.getSavePath();
        this.items.delete(id);
        this.notify();
      });
      this.notify();
      this.trim();
    });
  }

  list(): DownloadEntry[] {
    return [...this.rows.values()].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
  }

  item(id: number): Electron.DownloadItem | undefined {
    return this.items.get(id);
  }

  /** Pause/resume/cancel live items; open/show completed files (done in ShellApp for shell access). */
  control(id: number, action: "pause" | "resume" | "cancel"): void {
    const item = this.items.get(id);
    if (!item) return;
    if (action === "pause") item.pause();
    if (action === "resume" && item.canResume()) item.resume();
    if (action === "cancel") item.cancel();
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private trim(): void {
    if (this.rows.size <= MAX_ROWS) return;
    const oldest = this.list().slice(MAX_ROWS);
    for (const row of oldest) this.rows.delete(row.id);
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}

function stateOf(item: Electron.DownloadItem): DownloadState {
  if (item.isPaused()) return "paused";
  return "progressing";
}
