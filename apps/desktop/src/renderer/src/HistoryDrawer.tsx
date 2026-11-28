import { useEffect, useState } from "react";
import type { TaskDetail, TaskMeta } from "../../shared/ipc";

// Task history drawer: list of past tasks, detail view, and "continue conversation".
export function HistoryDrawer({ onClose, onContinue }: { onClose: () => void; onContinue: (sessionFile: string) => void }) {
  const [tasks, setTasks] = useState<TaskMeta[]>([]);
  const [detail, setDetail] = useState<TaskDetail | null>(null);

  useEffect(() => {
    void window.oab.history.list().then(setTasks);
  }, []);

  const open = async (id: string) => setDetail(await window.oab.history.get(id));

  if (detail) {
    const OUTCOME = { done: "完成", cancelled: "已停止", failed: "失败" } as const;
    const outcome = detail.outcome ? OUTCOME[detail.outcome] : "未完成";
    const files = detail.events.filter((e) => e.kind === "file").map((e) => (e as { path: string }).path);
    const messages = detail.events.filter((e) => e.kind === "message" || e.kind === "handoff").map((e) => (e as { text?: string; reason?: string }).text ?? (e as { reason: string }).reason);
    const tools = detail.events.filter((e) => e.kind === "tool" && e.phase === "end");
    return (
      <div className="history">
        <div className="history-head">
          <button className="nav" onClick={() => setDetail(null)}>←</button>
          <span className="context">{new Date(detail.startedAt).toLocaleString()}</span>
        </div>
        <div className="history-body">
          <div className="entry user">{detail.text}</div>
          <div className="entry mode">{detail.mode === "local" ? "本机模式" : "对话模式"} · {outcome}</div>
          {tools.map((e, i) => (
            <div key={i} className="entry tool">
              ⚙ {(e as { tool: string }).tool}
            </div>
          ))}
          {files.map((path) => (
            <button key={path} className="file-card" title={path} onClick={() => void window.oab.agent.reveal(path)}>
              <span>📄</span>
              <span className="file-name">{path.split("/").pop()}</span>
              <span className="file-action">在 Finder 中显示</span>
            </button>
          ))}
          {messages.map((text, i) => (
            <div key={i} className="entry agent">{text}</div>
          ))}
        </div>
        {detail.sessionFile ? (
          <button className="send history-continue" onClick={() => onContinue(detail.sessionFile!)}>
            继续对话
          </button>
        ) : null}
      </div>
    );
  }

  return (
    <div className="history">
      <div className="history-head">
        <span>历史任务</span>
        <button className="nav" onClick={onClose} aria-label="Close history">✕</button>
      </div>
      <div className="history-body">
        {tasks.length === 0 ? <div className="hint">还没有任务。</div> : null}
        {tasks.map((task) => (
          <button key={task.id} className="history-item" onClick={() => void open(task.id)}>
            <div className="history-line">
              <span className={`pill ${task.outcome ?? "running"}`}>{task.outcome === "done" ? "完成" : task.outcome === "cancelled" ? "已停止" : task.outcome === "failed" ? "失败" : "进行中"}</span>
              <span className="context">{new Date(task.startedAt).toLocaleString()}</span>
            </div>
            <div className="history-text">{task.text}</div>
          </button>
        ))}
      </div>
    </div>
  );
}
