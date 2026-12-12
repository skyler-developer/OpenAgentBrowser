import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { HistoryVisit } from "../../shared/ipc";

// Browser history page (matrix H2, ⌘Y): date-grouped visits with a filter box, per-row delete and
// clear-all. Covers the page area while open.
export function HistoryPage({ railWidth, onClose }: { railWidth: number; onClose(): void }) {
  const [visits, setVisits] = useState<HistoryVisit[]>([]);
  const [query, setQuery] = useState("");

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [actionStatus, setActionStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const request = useRef({ version: 0 });
  const search = useRef<HTMLInputElement>(null);

  const loadVisits = useCallback(() => {
    const tracker = request.current;
    const current = ++tracker.version;
    return window.piBrowser.browserHistory.list().then((rows) => {
      if (current === tracker.version) setVisits(rows);
    }).catch(() => {
      if (current === tracker.version) setLoadError("历史记录加载失败。已显示的记录和搜索条件已保留。");
    }).finally(() => {
      if (current === tracker.version) setLoading(false);
    });
  }, []);

  const reload = useCallback(() => {
    setLoading(true);
    setLoadError("");
    return loadVisits();
  }, [loadVisits]);

  useEffect(() => {
    const tracker = request.current;
    void loadVisits();
    return () => { tracker.version++; };
  }, [loadVisits]);

  const runAction = async (label: string, action: () => Promise<void>, refresh = false) => {
    if (pending.current) return;
    pending.current = true;
    const focusedAction = document.activeElement;
    setBusy(true);
    setActionStatus(`${label}…`);
    try {
      await action();
      setActionStatus(`${label}已完成`);
      if (refresh) {
        // The removed row may have owned focus; keep it inside the history page.
        if (document.activeElement === focusedAction || document.activeElement === document.body) search.current?.focus();
        await reload();
      }
    } catch {
      setActionStatus(`${label}失败，请重试。`);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  const groups = useMemo(() => groupByDay(visits, query), [visits, query]);

  return (
    <div className="page-overlay" style={{ left: railWidth }} role="dialog" aria-label="历史记录" tabIndex={-1}>
      <div className="page-overlay-head">
        <h2>历史记录</h2>
        <input ref={search} className="page-overlay-search" aria-label="搜索历史记录" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索历史记录" spellCheck={false} />
        <button
          className="nav"
          title="清空历史记录"
          aria-label="清空历史记录"
          disabled={busy || loading || visits.length === 0}
          onClick={() => {
            if (window.confirm("清空全部浏览历史记录？")) {
              void runAction("清空历史记录", () => window.piBrowser.browserHistory.clear(), true);
            }
          }}
        >
          清空
        </button>
        <button className="nav" onClick={onClose} aria-label="Close history" title="关闭历史记录（Esc）"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg></button>
      </div>
      <div className="page-overlay-body">
        <div className="status-text" role="status" aria-live="polite">{actionStatus}</div>
        {loading ? <div className="surface-state" role="status"><p className="surface-state-title">正在加载历史记录…</p></div> : null}
        {loadError ? <div className="surface-state" role="alert"><p className="surface-state-title">历史记录加载失败</p><p>{loadError}</p><button className="surface-state-action" onClick={() => void reload()} disabled={loading || busy}>重新加载历史记录</button></div> : null}
        {!loading && !loadError && groups.length === 0 ? (
          <div className="surface-state" role="status">
            <p className="surface-state-title">{visits.length === 0 ? "还没有浏览记录" : "没有匹配的记录"}</p>
            <p>{visits.length === 0 ? "访问网页后，记录会显示在这里。" : "试试其他标题或网址关键词。"}</p>
            {query ? <button className="surface-state-action" onClick={() => { setQuery(""); search.current?.focus(); }}>清除搜索条件</button> : null}
          </div>
        ) : null}
        {groups.map(([day, rows]) => (
          <section key={day} className="history-group">
            <h3>{day}</h3>
            {rows.map((row) => (
              <div key={row.id} className="history-row">
                <button className="history-open" onClick={(event) => void runAction("打开历史记录", () => window.piBrowser.tabs.navigate(row.url, event.metaKey || event.ctrlKey ? "new-tab" : undefined).then(() => undefined))} disabled={busy} title={`${row.title || row.url}\n${row.url}`}>
                  <span className="history-title">{row.title || row.url}</span>
                  <span className="history-url">{row.url}</span>
                </button>
                <button
                  className="history-remove"
                  aria-label="Remove entry"
                  title={`删除记录：${row.title || row.url}`}
                  disabled={busy || loading}
                  onClick={() => void runAction("删除记录", () => window.piBrowser.browserHistory.remove(row.id), true)}
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
                </button>
              </div>
            ))}
          </section>
        ))}
      </div>
    </div>
  );
}

/** Chrome groups by day: 今天 / 昨天 / 具体日期; the filter runs over title and URL. */
function groupByDay(visits: HistoryVisit[], query: string): Array<[string, HistoryVisit[]]> {
  const needle = query.trim().toLowerCase();
  const groups = new Map<string, HistoryVisit[]>();
  for (const visit of visits) {
    if (needle && !visit.title.toLowerCase().includes(needle) && !visit.url.toLowerCase().includes(needle)) continue;
    const day = dayLabel(new Date(visit.visitedAt));
    const rows = groups.get(day) ?? [];
    rows.push(visit);
    groups.set(day, rows);
  }
  return [...groups.entries()];
}

function dayLabel(date: Date): string {
  const today = new Date();
  const startOfDay = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const diff = Math.round((startOfDay(today) - startOfDay(date)) / 86_400_000);
  if (diff <= 0) return "今天";
  if (diff === 1) return "昨天";
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}
