import { useCallback, useEffect, useRef, useState } from "react";
import type { DownloadEntry, DownloadsApi } from "../../shared/ipc";

// Downloads (matrix H6): an indicator in shell chrome plus the ⌘⇧J list.
// Keep the indicator outside the native page so it stays visible while browsing.
function useDownloadState() {
  const [rows, setRows] = useState<DownloadEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const request = useRef({ version: 0 });
  const loadRows = useCallback(() => {
    const tracker = request.current;
    const current = ++tracker.version;
    return window.oab.downloads.list().then((next) => {
      if (current === tracker.version) setRows(next);
    }).catch(() => {
      if (current === tracker.version) setError("下载列表加载失败。已有下载不受影响，请重试。");
    }).finally(() => {
      if (current === tracker.version) setLoading(false);
    });
  }, []);
  const reload = useCallback(() => {
    setLoading(true);
    setError("");
    return loadRows();
  }, [loadRows]);
  useEffect(() => {
    const tracker = request.current;
    const off = window.oab.downloads.onChanged((next) => {
      // A newer push must not be overwritten by an older initial list response.
      tracker.version++;
      setRows(next);
      setLoading(false);
      setError("");
    });
    void loadRows();
    return () => { tracker.version++; off(); };
  }, [loadRows]);
  return { rows, loading, error, reload };
}

function useDownloadActions() {
  const [pending, setPending] = useState<number[]>([]);
  const [status, setStatus] = useState("");
  const inFlight = useRef(new Set<number>());
  const act = async (row: DownloadEntry, action: Parameters<DownloadsApi["action"]>[1], label: string) => {
    if (inFlight.current.has(row.id)) return;
    inFlight.current.add(row.id);
    setPending([...inFlight.current]);
    setStatus(`${label}：${row.filename}…`);
    try {
      await window.oab.downloads.action(row.id, action);
      // Row state comes only from the backend's changed event.
      setStatus(`${label}请求已发送：${row.filename}`);
    } catch {
      setStatus(`${label}失败：${row.filename}。请重试该操作。`);
    } finally {
      inFlight.current.delete(row.id);
      setPending([...inFlight.current]);
    }
  };
  return { pending, status, act };
}

function CloseIcon() {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>;
}

export function DownloadsIndicator({ open, onToggle }: { open: boolean; onToggle(trigger: HTMLButtonElement): void }) {
  const { rows } = useDownloadState();
  const active = rows.filter((row) => row.state === "progressing" || row.state === "paused");
  const label = active.length ? `下载内容，${active.length} 个未完成` : "下载内容";
  return (
    <button type="button" className={`nav downloads-indicator ${open ? "on" : ""}`} onClick={(event) => onToggle(event.currentTarget)} aria-label={label} aria-expanded={open} title={`${label}（⇧⌘J）`}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3v12m-4-4 4 4 4-4M4 16v4h16v-4" /></svg>
      {active.length ? <span aria-hidden="true" className="downloads-badge">{active.length > 9 ? "9+" : active.length}</span> : null}
    </button>
  );
}

export function DownloadsPage({ railWidth, onClose }: { railWidth: number; onClose(): void }) {
  const { rows, loading, error, reload } = useDownloadState();
  const { pending, status, act } = useDownloadActions();
  return (
    <div className="page-overlay" style={{ left: railWidth }} role="dialog" aria-label="下载内容" tabIndex={-1}>
      <div className="page-overlay-head">
        <h2>下载内容</h2>
        <button className="nav" onClick={onClose} aria-label="Close downloads" title="关闭下载内容（Esc）"><CloseIcon /></button>
      </div>
      <div className="page-overlay-body">
        <div className="status-text" role="status" aria-live="polite">{status}</div>
        {loading ? <div className="surface-state" role="status"><p className="surface-state-title">正在加载下载列表…</p></div> : null}
        {error ? <div className="surface-state" role="alert"><p className="surface-state-title">下载列表加载失败</p><p>{error}</p><button className="surface-state-action" onClick={() => void reload()} disabled={loading}>重新加载下载列表</button></div> : null}
        {!loading && !error && rows.length === 0 ? <div className="surface-state" role="status"><p className="surface-state-title">还没有下载</p><p>保存图片或文件后会出现在这里。</p></div> : null}
        {rows.map((row) => (
          <div key={row.id} className="history-row" aria-busy={pending.includes(row.id)}>
            <div className="history-open as-static">
              <span className="history-title" title={row.filename}>{row.filename}</span>
              <span className="history-url" title={row.savePath || row.url}>
                {stateLabel(row)} · {percent(row)}
                {row.savePath ? ` · ${row.savePath}` : ""}
              </span>
              {row.state === "interrupted" ? <span className="hint">下载中断，请从原网页重新下载。</span> : null}
              {pending.includes(row.id) ? <span className="hint">正在处理下载操作…</span> : null}
            </div>
            {row.state === "progressing" ? (
              <>
                <button className="nav" title={`暂停下载：${row.filename}`} aria-label={`暂停下载：${row.filename}`} disabled={pending.includes(row.id)} onClick={() => void act(row, "pause", "暂停下载")}>暂停</button>
                <button className="nav" title={`取消下载：${row.filename}`} aria-label="Cancel download" disabled={pending.includes(row.id)} onClick={() => void act(row, "cancel", "取消下载")}><CloseIcon /></button>
              </>
            ) : null}
            {row.state === "paused" ? (
              <button className="nav" title={`继续下载：${row.filename}`} aria-label={`继续下载：${row.filename}`} disabled={pending.includes(row.id)} onClick={() => void act(row, "resume", "继续下载")}>继续</button>
            ) : null}
            {row.state === "completed" ? (
              <>
                <button className="nav" title={`打开：${row.filename}`} aria-label={`打开：${row.filename}`} disabled={pending.includes(row.id)} onClick={() => void act(row, "open", "打开文件")}>打开</button>
                <button className="nav" title={`在访达中显示：${row.filename}`} aria-label={`在访达中显示：${row.filename}`} disabled={pending.includes(row.id)} onClick={() => void act(row, "show", "在访达中显示")}>显示</button>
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
