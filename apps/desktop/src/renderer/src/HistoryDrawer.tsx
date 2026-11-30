import { useEffect, useRef, useState } from "react";
import type { ConversationDetail, ConversationSummary, TaskOutcome } from "../../shared/ipc";

const OUTCOME: Record<TaskOutcome, string> = { done: "完成", cancelled: "已停止", failed: "失败" };

export function HistoryDrawer({ onClose, onOpenConversation }: { onClose: () => void; onOpenConversation: (conversation: ConversationDetail) => void }) {
  const [conversations, setConversations] = useState<ConversationSummary[] | null>(null);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState("");
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    let cancelled = false;
    void window.oab.history.list().then(
      (items) => { if (!cancelled) setConversations(items); },
      () => { if (!cancelled) setError("加载历史会话失败，请关闭后重试。"); },
    );
    return () => {
      cancelled = true;
      mounted.current = false;
    };
  }, []);

  const open = async (id: string) => {
    setOpening(true);
    setError("");
    try {
      const detail = await window.oab.history.get(id);
      if (!mounted.current) return;
      if (detail) onOpenConversation(detail);
      else setError("该会话已不在历史记录中，请关闭后刷新列表。");
    } catch {
      if (mounted.current) setError("读取会话失败，请重试。");
    } finally {
      if (mounted.current) setOpening(false);
    }
  };

  return (
    <div className="history">
      <div className="history-head">
        <span>历史会话</span>
        <button className="nav" onClick={onClose} title="关闭历史会话" aria-label="关闭历史会话">
          <svg className="panel-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
            <path d="m6 6 12 12M18 6 6 18" />
          </svg>
        </button>
      </div>
      <div className="history-body">
        {error ? <div className="hint" role="status">{error}</div> : null}
        {!conversations && !error ? <div className="hint">正在加载…</div> : null}
        {conversations?.length === 0 ? <div className="hint">还没有会话。</div> : null}
        {conversations?.map((conversation) => (
          <button key={conversation.id} className="history-item" disabled={opening} onClick={() => void open(conversation.id)}>
            <span className="history-text">{conversation.title}</span>
            <span className="history-line">
              <span className={`history-outcome ${conversation.latestOutcome ?? "running"}`} title="最后一轮的状态">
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
