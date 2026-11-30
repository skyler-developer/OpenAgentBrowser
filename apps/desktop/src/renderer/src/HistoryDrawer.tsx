import { useEffect, useId, useRef, useState } from "react";
import type { ConversationDetail, ConversationSummary, TaskOutcome } from "../../shared/ipc";

const OUTCOME: Record<TaskOutcome, string> = { done: "完成", cancelled: "已停止", failed: "失败" };

export function HistoryDrawer({ onClose, onOpenConversation }: { onClose: () => void; onOpenConversation: (conversation: ConversationDetail) => void }) {
  const titleId = useId();
  const [conversations, setConversations] = useState<ConversationSummary[] | null>(null);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [retrySeq, setRetrySeq] = useState(0);
  const mounted = useRef(false);
  const dismissed = useRef(false);
  const openingLock = useRef(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    mounted.current = true;
    dismissed.current = false;
    closeRef.current?.focus();
    return () => { mounted.current = false; };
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
        setError("加载历史会话失败，请点击刷新列表重试。");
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

  return (
    <div
      className="history"
      role="dialog"
      aria-labelledby={titleId}
      onKeyDown={(event) => {
        if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
      }}
    >
      <div className="history-head">
        <span id={titleId}>历史会话</span>
        <button ref={closeRef} className="nav" onClick={close} title="关闭历史会话（Esc）" aria-label="关闭历史会话">
          <svg className="panel-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
            <path d="m6 6 12 12M18 6 6 18" />
          </svg>
        </button>
      </div>
      <div className="history-toolbar">
        <span className="history-status" role="status" aria-atomic="true">
          {openingId ? "正在打开会话…" : loading ? "正在加载历史会话…" : conversations ? `${conversations.length} 个会话` : "历史会话加载失败"}
        </span>
        <button className="chip" aria-disabled={loading || openingId !== null} onClick={refresh}>刷新列表</button>
      </div>
      {error ? <p className="history-error" role="alert">{error}</p> : null}
      <div className="history-body" role="region" aria-label="历史会话列表" tabIndex={0} aria-busy={loading || openingId !== null}>
        {!conversations && loading ? <div className="history-empty">正在读取本地会话记录，请稍候。</div> : null}
        {conversations?.length === 0 ? <div className="history-empty">还没有历史会话。关闭此面板后，输入任务开始对话。</div> : null}
        {conversations?.map((conversation) => (
          <button
            key={conversation.id}
            className={`history-item ${openingId === conversation.id ? "opening" : ""}`}
            title={conversation.title}
            aria-disabled={loading || openingId !== null}
            aria-busy={openingId === conversation.id}
            onClick={() => void open(conversation.id)}
          >
            <span className="history-text">{conversation.title}</span>
            <span className="history-line">
              <span className={`history-outcome ${conversation.latestOutcome ?? "unfinished"}`} title="最后一轮的状态">
                {conversation.latestOutcome ? OUTCOME[conversation.latestOutcome] : "未完成"}
              </span>
              <span>{conversation.turnCount} 轮 · {new Date(conversation.updatedAt).toLocaleString()}</span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
