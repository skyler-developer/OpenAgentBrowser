// Download tracking (matrix H6): wraps DownloadItems into plain rows the renderer can show.
// The toolbar indicator and downloads tab read from here.

import { app, type Session } from "electron";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { isActiveDownload, type DownloadEntry, type DownloadState } from "../shared/ipc";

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
      // Avoid clobbering: a file already in the folder makes the new one "name (n).ext", extension kept.
      let target = join(downloadDir, row.filename);
      for (let n = 1; existsSync(target); n++) target = join(downloadDir, row.filename.replace(/(\.[^.]*)?$/, ` (${n})$1`));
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
        this.trim();
        this.notify();
      });
      this.trim();
      this.notify();
    });
  }

  list(): DownloadEntry[] {
    return [...this.rows.values()].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
  }

  get(id: number): DownloadEntry | undefined {
    return this.rows.get(id);
  }

  /** Removing records never changes files or stops active downloads. */
  remove(id: number): void {
    const row = this.rows.get(id);
    if (row && !isActiveDownload(row.state) && this.rows.delete(id)) this.notify();
  }

  clearFinished(): void {
    for (const [id, row] of this.rows) {
      if (!isActiveDownload(row.state)) this.rows.delete(id);
    }
    this.notify();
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
    const oldest = this.list().filter((row) => !isActiveDownload(row.state)).slice(Math.max(0, MAX_ROWS - this.items.size));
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
