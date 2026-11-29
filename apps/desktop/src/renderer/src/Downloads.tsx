import { useEffect, useState } from "react";
import type { DownloadEntry } from "../../shared/ipc";

// Downloads (matrix H6): a bottom-right bubble while something is in flight, plus the ⌘⇧J list.
// Electron ships no download UI at all, so both views share these rows.

export function useDownloads(): DownloadEntry[] {
  const [rows, setRows] = useState<DownloadEntry[]>([]);
  useEffect(() => {
    void window.oab.downloads.list().then(setRows);
    return window.oab.downloads.onChanged(setRows);
  }, []);
  return rows;
}

export function DownloadsBubble({ railWidth, onOpenAll }: { railWidth: number; onOpenAll(): void }) {
  const rows = useDownloads();
  const active = rows.filter((row) => row.state === "progressing" || row.state === "paused");
  if (active.length === 0) return null;
  return (
    <div className="downloads-bubble" style={{ left: railWidth }} role="status">
      <div className="downloads-head">
        <strong>下载（{active.length}）</strong>
        <button className="nav" onClick={onOpenAll} title="查看全部下载">全部</button>
      </div>
      {active.slice(0, 3).map((row) => (
        <div key={row.id} className="download-row">
          <span className="download-name" title={row.savePath}>{row.filename}</span>
          <span className="download-meta">{percent(row)}</span>
          <button className="nav" onClick={() => void window.oab.downloads.action(row.id, "cancel")} aria-label="Cancel download">✕</button>
        </div>
      ))}
    </div>
  );
}

export function DownloadsPage({ railWidth, onClose }: { railWidth: number; onClose(): void }) {
  const rows = useDownloads();
  return (
    <div className="page-overlay" style={{ left: railWidth }} role="dialog" aria-label="下载内容">
      <div className="page-overlay-head">
        <h2>下载内容</h2>
        <button className="nav" onClick={onClose} aria-label="Close downloads">✕</button>
      </div>
      <div className="page-overlay-body">
        {rows.length === 0 ? <p className="hint">还没有下载。保存图片或文件后会出现在这里。</p> : null}
        {rows.map((row) => (
          <div key={row.id} className="history-row">
            <div className="history-open as-static">
              <span className="history-title">{row.filename}</span>
              <span className="history-url">
                {stateLabel(row)} · {percent(row)}
                {row.savePath ? ` · ${row.savePath}` : ""}
              </span>
            </div>
            {row.state === "progressing" ? (
              <>
                <button className="nav" title="暂停" onClick={() => void window.oab.downloads.action(row.id, "pause")}>⏸</button>
                <button className="nav" title="取消" onClick={() => void window.oab.downloads.action(row.id, "cancel")}>✕</button>
              </>
            ) : null}
            {row.state === "paused" ? (
              <button className="nav" title="继续" onClick={() => void window.oab.downloads.action(row.id, "resume")}>▶</button>
            ) : null}
            {row.state === "completed" ? (
              <>
                <button className="nav" title="打开" onClick={() => void window.oab.downloads.action(row.id, "open")}>打开</button>
                <button className="nav" title="在访达中显示" onClick={() => void window.oab.downloads.action(row.id, "show")}>显示</button>
              </>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  );
}

function percent(row: DownloadEntry): string {
  if (row.totalBytes <= 0) return row.state === "completed" ? "完成" : `${formatBytes(row.receivedBytes)}`;
  return `${Math.min(100, Math.round((row.receivedBytes / row.totalBytes) * 100))}%`;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1 << 20) return `${(bytes / (1 << 20)).toFixed(1)} MB`;
  if (bytes >= 1 << 10) return `${(bytes / (1 << 10)).toFixed(0)} KB`;
  return `${bytes} B`;
}

function stateLabel(row: DownloadEntry): string {
  if (row.state === "progressing") return "下载中";
  if (row.state === "paused") return "已暂停";
  if (row.state === "completed") return "已完成";
  if (row.state === "cancelled") return "已取消";
  return "失败";
}
