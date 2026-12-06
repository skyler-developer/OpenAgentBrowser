import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { HISTORY_COLUMN_WIDTH } from "../../shared/history-column";
import type { AgentMode, ConversationDetail, ConversationSummary, TaskOutcome } from "../../shared/ipc";
import productLogo from "./assets/product-logo.png";

const OUTCOME: Record<TaskOutcome, string> = { done: "完成", cancelled: "已停止", failed: "失败" };

type ModeFilter = "all" | AgentMode;

const FILTERS: ReadonlyArray<{ value: ModeFilter; label: string }> = [
  { value: "all", label: "全部" },
  { value: "chat", label: "对话" },
  { value: "local", label: "本机" },
];

const DAY_MS = 86_400_000;

/** Tabbit groups its history by date; the same buckets keep long lists scannable. */
function bucketLabel(iso: string, now: number): string {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const start = today.getTime();
  const time = new Date(iso).getTime();
  if (time >= start) return "今天";
  if (time >= start - DAY_MS) return "昨天";
  if (time >= start - 6 * DAY_MS) return "近 7 天";
  return "更早";
}

function formatTime(iso: string, now: number): string {
  const time = new Date(iso).getTime();
  const elapsed = Math.max(0, now - time);
  if (elapsed < 60_000) return "刚刚";
  if (elapsed < 3_600_000) return `${Math.floor(elapsed / 60_000)} 分钟前`;
  if (elapsed < DAY_MS) return `${Math.floor(elapsed / 3_600_000)} 小时前`;
  if (elapsed < 2 * DAY_MS) return "昨天";
  if (elapsed < 7 * DAY_MS) return `${Math.floor(elapsed / DAY_MS)} 天前`;
  const date = new Date(time);
  return date.getFullYear() === new Date(now).getFullYear()
    ? `${date.getMonth() + 1} 月 ${date.getDate()} 日`
    : `${date.getFullYear()} 年 ${date.getMonth() + 1} 月 ${date.getDate()} 日`;
}

function outcomeLabel(outcome?: TaskOutcome): string {
  return outcome ? OUTCOME[outcome] : "未完成";
}

function HistoryIcon({ name }: { name: "back" | "refresh" | "search" | "clear" }) {
  const path = {
    back: "M19 12H5m7-7-7 7 7 7",
    refresh: "M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6",
    search: "M16 16l4 4M18 11a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z",
    clear: "m6 6 12 12M18 6 6 18",
  }[name];
  return (
    <svg className="panel-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={path} />
    </svg>
  );
}

/** Task history, shaped like Tabbit's: mode scope filter, title search, date-grouped rows of
 * "状态点 + 标题 + 相对时间". `overlay` floats above the narrow sidebar with a dismissible backdrop;
 * `column` is the nonmodal left column of the new-tab surface, dismissed from the panel's toggle. */
export function HistoryDrawer({ variant, closing, width, onResize, live, onSwitchLive, onClose, onOpenConversation }: {
  variant: "overlay" | "column";
  /** True only for the visual exit copy; the parent has already restored the underlying UI. */
  closing: boolean;
  /** Current column width in CSS pixels; the parent owns and persists it. */
  width: number;
  onResize: (width: number) => void;
  /** Conversations still running in memory (ADR 0013); they are switched to, not resumed. */
  live: ReadonlyArray<{ id: string; title: string; active: boolean }>;
  onSwitchLive: (id: string) => void;
  onClose: () => void;
  onOpenConversation: (conversation: ConversationDetail) => void;
}) {
  const titleId = useId();
  const [conversations, setConversations] = useState<ConversationSummary[] | null>(null);
  const [filter, setFilter] = useState<ModeFilter>("all");
  const [titleQuery, setTitleQuery] = useState("");
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [retrySeq, setRetrySeq] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const mounted = useRef(false);
  const dismissed = useRef(false);
  const openingLock = useRef(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const columnResize = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null);
  const stepWidth = (next: number) => onResize(Math.max(HISTORY_COLUMN_WIDTH.min, Math.min(HISTORY_COLUMN_WIDTH.max, next)));

  // Edge drag: track the pointer until release; the width follows the pointer's horizontal travel.
  const onResizePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || columnResize.current) return;
    columnResize.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: width };
    event.currentTarget.setPointerCapture(event.pointerId);
    event.preventDefault();
  };
  const onResizePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = columnResize.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    stepWidth(drag.startWidth + event.clientX - drag.startX);
  };
  const onResizePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (columnResize.current?.pointerId !== event.pointerId) return;
    columnResize.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const onResizeKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 64 : 16;
    if (event.key === "ArrowLeft") stepWidth(width - step);
    else if (event.key === "ArrowRight") stepWidth(width + step);
    else if (event.key === "Home") stepWidth(HISTORY_COLUMN_WIDTH.min);
    else if (event.key === "End") stepWidth(HISTORY_COLUMN_WIDTH.max);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  useEffect(() => {
    mounted.current = true;
    dismissed.current = false;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (closing) return;
    // Reopening during exit reuses this component, including its dismiss guard and focus path.
    dismissed.current = false;
    (variant === "column" ? searchRef.current : closeRef.current)?.focus({ preventScroll: true });
  }, [closing, variant]);

  // Relative times stay honest while the drawer remains open.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void window.oab.history.list().then(
      (items) => {
        if (cancelled || dismissed.current) return;
        setConversations(items);
        setLoading(false);
      },
      () => {
        if (cancelled || dismissed.current) return;
        setError("加载历史会话失败。请点击刷新重试。");
        setLoading(false);
      },
    );
    return () => { cancelled = true; };
  }, [retrySeq]);

  const close = () => {
    if (dismissed.current) return;
    dismissed.current = true;
    onClose();
    // The parent restores the trigger or focuses the new conversation composer.
  };

  const refresh = () => {
    if (loading || openingLock.current) return;
    setError("");
    setLoading(true);
    setRetrySeq((seq) => seq + 1);
  };

  const open = async (id: string) => {
    if (openingLock.current || loading || dismissed.current) return;
    openingLock.current = true;
    setOpeningId(id);
    setError("");
    try {
      const detail = await window.oab.history.get(id);
      if (!mounted.current || dismissed.current) return;
      if (detail) {
        dismissed.current = true;
        onOpenConversation(detail);
      } else setError("该会话已不在历史记录中，请刷新列表后选择其他会话。");
    } catch {
      if (mounted.current && !dismissed.current) setError("读取会话失败，请再次选择该会话，或刷新列表。");
    } finally {
      openingLock.current = false;
      if (mounted.current && !dismissed.current) setOpeningId(null);
    }
  };

  const needle = titleQuery.trim().toLowerCase();
  const filtered = useMemo(
    () => (conversations ?? []).filter((conversation) => (filter === "all" || conversation.mode === filter) && (!needle || conversation.title.toLowerCase().includes(needle))),
    [conversations, filter, needle],
  );
  const groups = useMemo(() => {
    const buckets = new Map<string, ConversationSummary[]>();
    for (const conversation of filtered) {
      const label = bucketLabel(conversation.updatedAt, now);
      const bucket = buckets.get(label);
      if (bucket) bucket.push(conversation);
      else buckets.set(label, [conversation]);
    }
    return [...buckets.entries()];
  }, [filtered, now]);

  const hasConversations = (conversations?.length ?? 0) > 0;
  const liveMatches = live.filter((item) => !needle || item.title.toLowerCase().includes(needle));
  const filteredOut = hasConversations && filtered.length === 0;
  const resetFilters = () => {
    setFilter("all");
    setTitleQuery("");
  };
  const statusText = openingId ? "正在打开会话…" : loading ? "正在加载历史会话…" : error ? error : `${filtered.length} 个会话`;

  const dialog = (
    <div
      ref={dialogRef}
      className={`history history-${variant} ${closing ? "closing" : ""}`}
      role="dialog"
      aria-labelledby={titleId}
      aria-modal={variant === "overlay" ? true : undefined}
      aria-hidden={closing || undefined}
      inert={closing}
      onKeyDown={(event: ReactKeyboardEvent<HTMLDivElement>) => {
        if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "Tab" && variant === "overlay") {
          const focusable = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>(
            'button:not(:disabled):not([aria-disabled="true"]), input:not(:disabled), [tabindex="0"]',
          ) ?? []).filter((element) => element.getClientRects().length > 0);
          const first = focusable[0];
          const last = focusable.at(-1);
          if (!first || !last) return;
          if (event.shiftKey && (document.activeElement === first || !dialogRef.current?.contains(document.activeElement))) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
          }
          return;
        }
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
      }}
    >
      <div className="history-head">
        {variant === "column" ? <img className="history-mark" src={productLogo} alt="" width="24" height="24" aria-hidden="true" /> : (
          <button ref={closeRef} className="nav history-back" onClick={close} title="返回对话（Esc）" aria-label="返回对话">
            <HistoryIcon name="back" />
          </button>
        )}
        <span className="history-title" id={titleId}>{variant === "column" ? "最近" : "历史会话"}</span>
        <button className="nav" onClick={refresh} disabled={loading || openingId !== null} title="刷新列表" aria-label="刷新列表">
          <HistoryIcon name="refresh" />
        </button>
      </div>
      <div className="history-filters">
        <div className="history-tabs" role="group" aria-label="按模式筛选历史会话">
          {FILTERS.map((option) => (
            <button key={option.value} type="button" className="history-tab" aria-pressed={filter === option.value} onClick={() => setFilter(option.value)}>
              {option.label}
            </button>
          ))}
        </div>
        <div className="history-search">
          <HistoryIcon name="search" />
          <input
            ref={searchRef}
            value={titleQuery}
            onChange={(event) => setTitleQuery(event.target.value)}
            onKeyDown={(event) => {
              // First Escape clears the filter; the next one closes the drawer.
              if (event.key !== "Escape" || !titleQuery || event.nativeEvent.isComposing || event.keyCode === 229) return;
              event.preventDefault();
              event.stopPropagation();
              setTitleQuery("");
            }}
            placeholder="搜索历史记录"
            aria-label="搜索历史记录"
            spellCheck={false}
          />
          {titleQuery ? (
            <button type="button" className="history-clear" aria-label="清除搜索" onClick={() => setTitleQuery("")}>
              <HistoryIcon name="clear" />
            </button>
          ) : null}
        </div>
      </div>
      {variant === "column" ? (
        <div
          className="history-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label="调整历史栏宽度"
          aria-valuenow={width}
          aria-valuemin={HISTORY_COLUMN_WIDTH.min}
          aria-valuemax={HISTORY_COLUMN_WIDTH.max}
          aria-valuetext={`${width} 像素`}
          title="拖拽调整宽度（← → 微调，Shift 加速）"
          tabIndex={0}
          onPointerDown={onResizePointerDown}
          onPointerMove={onResizePointerMove}
          onPointerUp={onResizePointerUp}
          onPointerCancel={onResizePointerUp}
          onKeyDown={onResizeKeyDown}
        />
      ) : null}
      <p className="history-live" role="status" aria-atomic="true">{statusText}</p>
      {error ? (
        <div className="history-error-row">
          <p className="history-error" role="alert">{error}</p>
          <button className="chip" aria-disabled={loading || openingId !== null} onClick={refresh}>重试</button>
        </div>
      ) : null}
      <div className="history-body" role="region" aria-label="历史会话列表" tabIndex={0} aria-busy={loading || openingId !== null}>
        {!conversations && loading ? <div className="history-empty">正在读取本地会话记录，请稍候。</div> : null}
        {conversations && !hasConversations && !liveMatches.length ? <div className="history-empty">还没有历史会话。返回后输入任务，第一段对话会出现在这里。</div> : null}
        {liveMatches.length ? (
          <section className="history-group" aria-label="进行中">
            <h2 className="history-group-title">进行中</h2>
            {liveMatches.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`history-item live ${item.active ? "opening" : ""}`}
                title={item.title}
                aria-label={`${item.title}，回复中${item.active ? "，当前显示" : ""}`}
                aria-current={item.active ? "true" : undefined}
                onClick={() => onSwitchLive(item.id)}
              >
                <span className="history-dot live" aria-hidden="true" />
                <span className="history-text">{item.title || "新对话"}</span>
                <span className="history-time">{item.active ? "当前" : "回复中"}</span>
              </button>
            ))}
          </section>
        ) : null}
        {filteredOut ? (
          <div className="history-empty">
            <p>{needle ? "没有匹配的历史会话。" : "该模式下还没有会话。"}</p>
            <button className="chip" onClick={resetFilters}>{needle ? "清除搜索" : "查看全部会话"}</button>
          </div>
        ) : null}
        {groups.map(([label, items]) => (
          <section className="history-group" key={label} aria-label={label}>
            <h2 className="history-group-title">{label}</h2>
            {items.map((conversation) => {
              const outcome = outcomeLabel(conversation.latestOutcome);
              const time = formatTime(conversation.updatedAt, now);
              const model = conversation.modelName ? `${conversation.providerName ? `${conversation.providerName} · ` : ""}${conversation.modelName}` : "";
              return (
                <button
                  key={conversation.id}
                  className={`history-item ${openingId === conversation.id ? "opening" : ""}`}
                  title={`${conversation.title}${conversation.projectName ? `\n项目：${conversation.projectName} · ${conversation.projectPath ?? ""}` : ""}${model ? `\n${model}` : ""}\n${outcome} · ${conversation.turnCount} 轮 · ${new Date(conversation.updatedAt).toLocaleString()}`}
                  aria-label={`${conversation.title}${conversation.projectName ? `，项目 ${conversation.projectName}` : ""}${model ? `，${model}` : ""}，${outcome}，${conversation.turnCount} 轮，${time}`}
                  aria-disabled={loading || openingId !== null}
                  aria-busy={openingId === conversation.id}
                  onClick={() => void open(conversation.id)}
                >
                  <span className={`history-dot ${conversation.latestOutcome ?? "unfinished"}`} aria-hidden />
                  <span className="history-text">{conversation.title}</span>
                  {conversation.projectName ? <span className="history-project" title={conversation.projectPath}>{conversation.projectName}</span> : null}
                  <span className="history-time">{openingId === conversation.id ? "打开中…" : time}</span>
                </button>
              );
            })}
          </section>
        ))}
      </div>
    </div>
  );

  if (variant === "column") return dialog;
  return (
    <div className={`history-layer ${closing ? "closing" : ""}`}>
      <div className="history-backdrop" aria-hidden="true" onClick={close} />
      {dialog}
    </div>
  );
}
