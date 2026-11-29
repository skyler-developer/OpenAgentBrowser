import { useEffect, useMemo, useState } from "react";
import type { HistoryVisit } from "../../shared/ipc";

// Browser history page (matrix H2, ⌘Y): date-grouped visits with a filter box, per-row delete and
// clear-all. Covers the page area while open.
export function HistoryPage({ railWidth, onClose }: { railWidth: number; onClose(): void }) {
  const [visits, setVisits] = useState<HistoryVisit[]>([]);
  const [query, setQuery] = useState("");

  const reload = () => void window.oab.browserHistory.list().then(setVisits);

  useEffect(() => {
    reload();
  }, []);

  const groups = useMemo(() => groupByDay(visits, query), [visits, query]);

  return (
    <div className="page-overlay" style={{ left: railWidth }} role="dialog" aria-label="历史记录">
      <div className="page-overlay-head">
        <h2>历史记录</h2>
        <input className="page-overlay-search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索历史记录" spellCheck={false} />
        <button
          className="nav"
          title="清空历史记录"
          onClick={() => {
            if (window.confirm("清空全部浏览历史记录？")) {
              void window.oab.browserHistory.clear().then(reload);
            }
          }}
        >
          清空
        </button>
        <button className="nav" onClick={onClose} aria-label="Close history">✕</button>
      </div>
      <div className="page-overlay-body">
        {groups.length === 0 ? <p className="hint">{visits.length === 0 ? "还没有浏览记录。" : "没有匹配的记录。"}</p> : null}
        {groups.map(([day, rows]) => (
          <section key={day} className="history-group">
            <h3>{day}</h3>
            {rows.map((row) => (
              <div key={row.id} className="history-row">
                <button className="history-open" onClick={() => void window.oab.tabs.navigate(row.url)} title={row.url}>
                  <span className="history-title">{row.title || row.url}</span>
                  <span className="history-url">{row.url}</span>
                </button>
                <button
                  className="history-remove"
                  aria-label="Remove entry"
                  onClick={() => void window.oab.browserHistory.remove(row.id).then(reload)}
                >
                  ✕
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
