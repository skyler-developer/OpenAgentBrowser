import { useCallback, useEffect, useRef, useState } from "react";
import { isActiveDownload, type DownloadAction, type DownloadEntry } from "../../shared/ipc";

function useDownloadState() {
  const [rows, setRows] = useState<DownloadEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const request = useRef({ version: 0 });
  const loadRows = useCallback(() => {
    const tracker = request.current;
    const current = ++tracker.version;
    return window.piBrowser.downloads.list().then((next) => {
      if (current === tracker.version) { setRows(next); setError(false); }
    }).catch(() => {
      if (current === tracker.version) setError(true);
    }).finally(() => {
      if (current === tracker.version) setLoading(false);
    });
  }, []);
  useEffect(() => {
    const tracker = request.current;
    const off = window.piBrowser.downloads.onChanged((next) => {
      // A newer push must not be overwritten by an older list response.
      tracker.version++;
      setRows(next);
      setLoading(false);
      setError(false);
    });
    void loadRows();
    return () => { tracker.version++; off(); };
  }, [loadRows]);
  return { rows, loading, error, loadRows };
}

type IconName = "download" | "search" | "folder" | "file" | "close" | "link";
const ICON_PATHS: Record<IconName, string> = {
  download: "M12 3v12m-4-4 4 4 4-4M4 16v4h16v-4",
  search: "m15 15 5 5M16.5 10.5a6 6 0 1 1-12 0 6 6 0 0 1 12 0Z",
  folder: "M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z",
  file: "M6 3h8l4 4v14H6ZM14 3v5h4M9 12h6m-6 4h6",
  close: "m6 6 12 12M18 6 6 18",
  link: "M10 13a4 4 0 0 0 6 0l4-4a4 4 0 0 0-6-6l-2 2m2 6a4 4 0 0 0-6 0l-4 4a4 4 0 0 0 6 6l2-2",
};

function DownloadIcon({ name }: { name: IconName }) {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={ICON_PATHS[name]} /></svg>;
}

export function DownloadsIndicator({ active, onOpen }: { active: boolean; onOpen(): void }) {
  const { rows } = useDownloadState();
  const count = rows.filter((row) => isActiveDownload(row.state)).length;
  const label = count ? `下载记录，${count} 个未完成` : "下载记录";
  return (
    <button type="button" className={`nav downloads-indicator ${active ? "on" : ""}`} onClick={onOpen} aria-label={label} title={`${label}（⇧⌘J）`}>
      <DownloadIcon name="download" />
      {count ? <span aria-hidden="true" className="downloads-badge">{count > 9 ? "9+" : count}</span> : null}
    </button>
  );
}

const dateFormatter = new Intl.DateTimeFormat("zh-CN", { dateStyle: "long" });

function groupByDay(rows: DownloadEntry[]) {
  const now = new Date();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const days = new Map<string, { label: string; rows: DownloadEntry[] }>();
  for (const row of rows) {
    const date = new Date(row.startedAt);
    const key = date.toDateString();
    const known = days.get(key);
    if (known) known.rows.push(row);
    else days.set(key, {
      label: key === now.toDateString() ? "今天" : key === yesterday.toDateString() ? "昨天" : dateFormatter.format(date),
      rows: [row],
    });
  }
  return days;
}

export function DownloadsPage({ tabId, visible }: { tabId: string; visible: boolean }) {
  const { rows, loading, error, loadRows } = useDownloadState();
  const [query, setQuery] = useState("");
  const [notice, setNotice] = useState<{ text: string; error: boolean }>();
  const inFlight = useRef(new Set<number | string>());
  const [pending, setPending] = useState<ReadonlySet<number | string>>(() => new Set());
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (visible && !document.querySelector(".permission-pop")) search.current?.focus({ preventScroll: true });
  }, [visible]);
  useEffect(() => window.piBrowser.downloads.onReload((id) => { if (id === tabId) void loadRows(); }), [tabId, loadRows]);

  const run = async (key: number | string, label: string, action: () => Promise<void>, options?: { onSuccess?: () => void; silentSuccess?: boolean }) => {
    const lock = inFlight.current;
    if (lock.has(key)) return;
    lock.add(key);
    setPending(new Set(lock));
    setNotice(undefined);
    try {
      await action();
      options?.onSuccess?.();
      if (!options?.silentSuccess) setNotice({ text: `${label}：已完成`, error: false });
    } catch {
      setNotice({ text: `${label}失败，请重试。`, error: true });
    } finally {
      lock.delete(key);
      setPending(new Set(lock));
    }
  };
  const restoreSearch = (trigger: HTMLButtonElement) => {
    if (document.activeElement === trigger || document.activeElement === document.body) search.current?.focus({ preventScroll: true });
  };
  const changeQuery = (value: string) => {
    setQuery(value);
    if (list.current) list.current.scrollTop = 0;
  };
  const term = query.trim().toLowerCase();
  const groups = groupByDay(term ? rows.filter((row) => [row.filename, row.url, row.savePath].some((value) => value.toLowerCase().includes(term))) : rows);
  const canClear = !term && rows.some((row) => !isActiveDownload(row.state));

  return (
    <main className="downloads-page" hidden={!visible} aria-labelledby="downloads-title">
      <header className="downloads-header">
        <h1 id="downloads-title"><DownloadIcon name="download" />下载记录</h1>
        <label className="downloads-search">
          <DownloadIcon name="search" />
          <input ref={search} type="search" aria-label="搜索下载记录" placeholder="搜索下载记录" value={query} onChange={(event) => changeQuery(event.target.value)} />
        </label>
        {canClear ? <button type="button" className="downloads-clear" aria-disabled={pending.has("clear")} title="清除已结束的下载记录，不会删除文件"
          onClick={(event) => {
            const trigger = event.currentTarget;
            void run("clear", "清除下载记录", window.piBrowser.downloads.clearFinished, { onSuccess: () => restoreSearch(trigger) });
          }}>全部清除</button> : null}
      </header>
      <div className="downloads-scroll" ref={list}>
        <div className="downloads-list">
          <div className="downloads-folder"><button type="button" className="downloads-link" aria-disabled={pending.has("folder")}
            onClick={() => void run("folder", "打开下载文件夹", window.piBrowser.downloads.openFolder, { silentSuccess: true })}><DownloadIcon name="folder" /><span>打开下载文件夹</span></button></div>
          {notice ? <p className={`downloads-notice${notice.error ? " error" : ""}`} role={notice.error ? "alert" : "status"}>{notice.text}</p> : null}
          {loading ? <div className="surface-state" role="status"><p className="surface-state-title">正在加载下载记录…</p></div> : null}
          {error ? <div className="surface-state" role="alert"><p className="surface-state-title">下载记录加载失败</p><p>已有下载不受影响。</p><button type="button" className="surface-state-action" onClick={() => void loadRows()}>重新加载</button></div> : null}
          {!loading && !error && groups.size === 0 ? <div className="surface-state downloads-empty" role="status"><DownloadIcon name="download" />
            <p className="surface-state-title">{term ? "未找到匹配的下载记录" : "暂无下载记录"}</p>
            <p>{term ? "试试其他文件名或下载链接。" : "从网页下载的文件会显示在这里。"}</p>
          </div> : null}
          {[...groups].map(([day, group]) => (
            <section className="downloads-group" key={day}>
              <h2>{group.label}</h2>
              <ul>
                {group.rows.map((row) => <DownloadRow key={row.id} row={row} busy={pending.has(row.id)} act={(action, label, trigger) => {
                  void run(row.id, `${label}「${row.filename}」`, () => window.piBrowser.downloads.action(row.id, action),
                    {
                      silentSuccess: action === "show" || action === "open",
                      onSuccess: action === "remove" && trigger ? () => restoreSearch(trigger) : undefined,
                    });
                }} />)}
              </ul>
            </section>
          ))}
        </div>
      </div>
    </main>
  );
}

function DownloadRow({ row, busy, act }: {
  row: DownloadEntry;
  busy: boolean;
  act(action: DownloadAction, label: string, trigger?: HTMLButtonElement): void;
}) {
  const active = isActiveDownload(row.state);
  const complete = row.state === "completed";
  const actionButton = (action: DownloadAction, label: string, icon?: IconName) => (
    <button type="button" className="downloads-row-action" title={label} aria-label={`${label}：${row.filename}`} aria-disabled={busy}
      onClick={(event) => act(action, label, event.currentTarget)}>{icon ? <DownloadIcon name={icon} /> : label}</button>
  );
  return (
    <li className="downloads-row" aria-busy={busy}>
      <span className="downloads-file-icon"><DownloadIcon name="file" /></span>
      <div className="downloads-file">
        {complete ? <button type="button" className="downloads-link downloads-filename" title={row.savePath || row.filename} aria-disabled={busy} onClick={() => act("open", "打开文件")}>{row.filename}</button>
          : <span className="downloads-filename" title={row.filename}>{row.filename}</span>}
        {active ? <>
          <span className="downloads-detail">{row.state === "paused" ? "已暂停" : "下载中"} · {formatBytes(row.receivedBytes)}{row.totalBytes > 0 ? ` / ${formatBytes(row.totalBytes)}` : ""}</span>
          {row.totalBytes > 0 ? <progress aria-label={`${row.filename} 下载进度`} value={row.receivedBytes} max={row.totalBytes} /> : null}
        </> : null}
        {row.state === "cancelled" ? <span className="downloads-detail">已取消</span> : null}
        {row.state === "interrupted" ? <span className="downloads-detail">下载中断，请从原网页重试</span> : null}
      </div>
      <div className="downloads-row-actions">
        {row.state === "progressing" ? actionButton("pause", "暂停") : null}
        {row.state === "paused" ? actionButton("resume", "继续") : null}
        {active ? actionButton("cancel", "取消下载", "close") : null}
        {!active && /^https?:\/\//i.test(row.url) ? actionButton("copyLink", "复制下载链接", "link") : null}
        {complete ? actionButton("show", "在文件夹中显示", "folder") : null}
        {!active ? actionButton("remove", "从记录中移除", "close") : null}
      </div>
    </li>
  );
}

function formatBytes(bytes: number): string {
  if (bytes >= 1 << 20) return `${(bytes / (1 << 20)).toFixed(1)} MB`;
  if (bytes >= 1 << 10) return `${(bytes / (1 << 10)).toFixed(0)} KB`;
  return `${bytes} B`;
}
