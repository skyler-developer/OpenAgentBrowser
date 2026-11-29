import { useEffect, useState } from "react";
import type { TaskDetail, TaskMeta } from "../../shared/ipc";
import { fileBadge, TOOL_LABEL, toolDetail } from "./AgentPanel";
import { Markdown } from "./Markdown";

// Task history drawer: list of past tasks, detail view, and "continue conversation".
export function HistoryDrawer({ onClose, onContinue }: { onClose: () => void; onContinue: (sessionFile: string) => void }) {
  const [tasks, setTasks] = useState<TaskMeta[]>([]);
  const [detail, setDetail] = useState<TaskDetail | null>(null);
  const [expandedTools, setExpandedTools] = useState<ReadonlySet<number>>(new Set());

  useEffect(() => {
    void window.oab.history.list().then(setTasks);
  }, []);

  const open = async (id: string) => {
    setExpandedTools(new Set());
    setDetail(await window.oab.history.get(id));
  };

  if (detail) {
    const OUTCOME = { done: "完成", cancelled: "已停止", failed: "失败" } as const;
    const outcome = detail.outcome ? OUTCOME[detail.outcome] : "未完成";
    const files = detail.events.filter((e) => e.kind === "file").map((e) => (e as { path: string }).path);
    const messages = detail.events.filter((e) => e.kind === "message" || e.kind === "handoff").map((e) => (e as { text?: string; reason?: string }).text ?? (e as { reason: string }).reason);
    const tools = detail.events.filter((e) => e.kind === "tool" && e.phase === "end");
    // Tool inputs only exist on start events; pair them by callId so the detail has content.
    const inputs = new Map(
      detail.events
        .filter((e) => e.kind === "tool" && e.phase === "start")
        .map((e) => {
          const start = e as { callId: string; input?: string };
          return [start.callId, start.input] as const;
        }),
    );
    return (
      <div className="history">
        <div className="history-head">
          <button className="nav" onClick={() => setDetail(null)}>←</button>
          <span className="context">{new Date(detail.startedAt).toLocaleString()}</span>
        </div>
        <div className="history-body">
          <div className="entry user">{detail.text}</div>
          <div className="entry mode">{detail.mode === "local" ? "本机模式" : "对话模式"} · {outcome}</div>
          {tools.map((e, i) => {
            const row = e as { callId: string; tool: string; durationMs?: number; isError?: boolean; output?: string };
            const input = inputs.get(row.callId);
            return (
              <div key={i} className={`entry tool ${row.isError ? "error" : ""} ${expandedTools.has(i) ? "expanded" : ""}`}>
                <button
                  className="tool-block"
                  title="展开/收起"
                  onClick={() =>
                    setExpandedTools((previous) => {
                      const next = new Set(previous);
                      if (next.has(i)) next.delete(i);
                      else next.add(i);
                      return next;
                    })
                  }
                >
                  <span className={`dot ${row.isError ? "fail" : "done"}`} aria-hidden />
                  <span className="tool-text">
                    {TOOL_LABEL[row.tool] ?? row.tool}
                    {row.durationMs !== undefined ? ` · ${row.durationMs} ms` : ""}
                  </span>
                  <span className="caret" aria-hidden>{expandedTools.has(i) ? "▾" : "▸"}</span>
                </button>
                <pre className="tool-detail">{toolDetail(row.tool, input, row.output)}</pre>
              </div>
            );
          })}
          {files.map((path) => (
            <button key={path} className="file-card" title={path} onClick={() => void window.oab.agent.reveal(path)}>
              <span className="file-badge">{fileBadge(path.split("/").pop() ?? path)}</span>
              <span className="file-name">{path.split("/").pop()}</span>
              <span className="file-action">在 Finder 中显示</span>
            </button>
          ))}
          {messages.map((text, i) => (
            <div key={i} className="entry agent">
              <Markdown text={text} />
            </div>
          ))}
          {/* Real trailing spacer: guarantees extra scrollable blank space at the bottom, so it is
              obvious when the last message has been reached (a padding-only gap was too subtle). */}
          <div className="history-tail" aria-hidden />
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
