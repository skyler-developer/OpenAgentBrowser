import { useEffect, useState } from "react";
import type { TaskMeta } from "../../shared/ipc";

// Task history drawer: picking a task opens that conversation in the panel, no second click needed.
export function HistoryDrawer({ onClose, onOpenTask }: { onClose: () => void; onOpenTask: (task: TaskMeta) => void }) {
  const [tasks, setTasks] = useState<TaskMeta[]>([]);

  useEffect(() => {
    void window.oab.history.list().then(setTasks);
  }, []);

  const OUTCOME = { done: "完成", cancelled: "已停止", failed: "失败" } as const;

  return (
    <div className="history">
      <div className="history-head">
        <span>历史任务</span>
        <button className="nav" onClick={onClose} aria-label="Close history">✕</button>
      </div>
      <div className="history-body">
        {tasks.length === 0 ? <div className="hint">还没有任务。</div> : null}
        {tasks.map((task) => (
          <button key={task.id} className="history-item" onClick={() => onOpenTask(task)}>
            <div className="history-line">
              <span className={`pill ${task.outcome ?? "running"}`}>{task.outcome ? OUTCOME[task.outcome] : "进行中"}</span>
              <span className="context">{new Date(task.startedAt).toLocaleString()}</span>
            </div>
            <div className="history-text">{task.text}</div>
          </button>
        ))}
      </div>
    </div>
  );
}
