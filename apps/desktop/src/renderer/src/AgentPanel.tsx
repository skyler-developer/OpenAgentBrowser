import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import type { AgentEvent, AgentMode, AgentState, TabSummary } from "../../shared/ipc";

interface Entry {
  key: number;
  kind: "user" | "agent" | "tool" | "handoff" | "mode" | "file" | "result" | "blocked";
  text: string;
  running?: boolean;
  error?: boolean;
  /** For file entries: the path to reveal. */
  path?: string;
}

export interface AgentPanelHandle {
  /** Loads a stored conversation; the next prompt continues it. */
  continueConversation(sessionFile: string): void;
}

const MODE_LABEL: Record<AgentMode, string> = { chat: "对话", local: "本机" };

const OUTCOME_LABEL = { done: "完成", cancelled: "已停止", failed: "失败" } as const;

interface TaskCounters {
  startedAt: number;
  tools: number;
  files: number;
}

/** One summary line per task: outcome, elapsed time, tool calls, files produced. */
function outcomeLine(outcome: keyof typeof OUTCOME_LABEL, task: TaskCounters): string {
  const seconds = ((Date.now() - task.startedAt) / 1000).toFixed(1);
  const parts = [`${seconds}s`, `${task.tools} 次工具调用`];
  if (task.files) parts.push(`${task.files} 个文件`);
  return `${OUTCOME_LABEL[outcome]} · ${parts.join(" · ")}`;
}

/** Turns an agent event into panel entries and updates the task counters. */
function entriesFor(event: AgentEvent, key: { current: number }, task: TaskCounters): Entry[] {
  switch (event.kind) {
    case "handoff":
      return [{ key: ++key.current, kind: "handoff", text: `${event.reason} 请你亲手完成这一步，然后告诉 Agent 继续。` }];
    case "blocked":
      return [{ key: ++key.current, kind: "blocked", text: `${event.host} 在「AI 不可访问的网站」名单里，已拒绝。` }];
    case "file":
      task.files += 1;
      return [{ key: ++key.current, kind: "file", text: event.path.split("/").pop() ?? event.path, path: event.path }];
    case "tool": {
      const label = `${event.tool}${event.input ? ` ${event.input}` : ""}`;
      if (event.phase === "start") {
        task.tools += 1;
        return [{ key: ++key.current, kind: "tool", text: label, running: true }];
      }
      return [{ key: ++key.current, kind: "tool", text: `${label} · ${event.durationMs ?? 0} ms${event.isError ? " (error)" : ""}`, error: event.isError }];
    }
    case "message":
      return [{ key: ++key.current, kind: "agent", text: event.text.trim() }];
    case "error":
      return [
        { key: ++key.current, kind: "agent", text: event.message, error: true },
        { key: ++key.current, kind: "result", text: outcomeLine("failed", task), error: true },
      ];
    case "done":
      return [{ key: ++key.current, kind: "result", text: outcomeLine("done", task) }];
    case "cancelled":
      return [{ key: ++key.current, kind: "result", text: outcomeLine("cancelled", task) }];
    case "session":
      return [];
  }
}

// The agent sidebar: task input, conversation, tool-call stream, stop button, mode switch.
export const AgentPanel = forwardRef<AgentPanelHandle, { activeTab?: TabSummary; onOpenHistory: () => void; onPromptSent: () => void }>(function AgentPanel(
  { activeTab, onOpenHistory, onPromptSent },
  ref,
) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [state, setState] = useState<AgentState>("stopped");
  const [mode, setModeState] = useState<AgentMode>("chat");
  const [input, setInput] = useState("");
  const key = useRef(0);
  const pendingStarts = useRef(new Map<string, number>());
  const listRef = useRef<HTMLDivElement>(null);
  const task = useRef<TaskCounters>({ startedAt: 0, tools: 0, files: 0 });
  /** Set when the user chose "continue conversation" in the history: the next prompt resumes it. */
  const resumeRef = useRef<string | undefined>(undefined);

  useImperativeHandle(ref, () => ({
    continueConversation(sessionFile) {
      resumeRef.current = sessionFile;
      setEntries((current) => [...current, { key: ++key.current, kind: "mode", text: "已加载历史对话。继续提问即可接着聊；Agent 会先重新查看当前标签页。" }]);
    },
  }));

  useEffect(() => {
    void window.oab.agent.state().then(setState);
    void window.oab.agent.mode().then(setModeState);
    const offState = window.oab.agent.onState(setState);
    const offMode = window.oab.agent.onMode(setModeState);
    const offEvent = window.oab.agent.onEvent((event: AgentEvent) => {
      if (event.kind === "tool" && event.phase === "end") {
        const startKey = pendingStarts.current.get(event.callId);
        pendingStarts.current.delete(event.callId);
        if (startKey !== undefined) {
          // Replace the "running" row in place so each call is one line.
          const ended = entriesFor(event, { current: 0 }, { startedAt: 0, tools: 0, files: 0 })[0]!;
          setEntries((current) => current.map((entry) => (entry.key === startKey ? { ...entry, text: ended.text, running: false, error: ended.error } : entry)));
          return;
        }
      }
      const next = entriesFor(event, key, task.current);
      if (event.kind === "tool" && event.phase === "start") pendingStarts.current.set(event.callId, next[0]!.key);
      if (next.length) setEntries((current) => [...current, ...next]);
    });
    return () => {
      offState();
      offMode();
      offEvent();
    };
  }, []);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [entries]);

  const running = state === "running";

  const switchMode = async (next: AgentMode) => {
    if (next === mode || running) return;
    await window.oab.agent.setMode(next);
    setEntries((current) => [
      ...current,
      {
        key: ++key.current,
        kind: "mode",
        text: next === "local" ? "已切换到本机模式：Agent 可以操作浏览器、读写文件、执行命令（终点动作仍由你完成）" : "已切换到对话模式：Agent 只能读取和浏览",
      },
    ]);
  };

  const newConversation = async () => {
    if (running) return;
    await window.oab.agent.reset();
    setEntries([]);
    resumeRef.current = undefined;
  };

  const submit = () => {
    const text = input.trim();
    if (!text || running) return;
    setEntries((current) => [...current, { key: ++key.current, kind: "user", text }]);
    setInput("");
    task.current = { startedAt: Date.now(), tools: 0, files: 0 };
    // The history drawer covers the panel; it must not hide the running task or its Stop button.
    onPromptSent();
    void window.oab.agent.prompt(text, resumeRef.current);
    resumeRef.current = undefined;
  };

  return (
    <div className={`agent ${mode === "local" ? "local" : ""}`}>
      <div className="agent-head">
        <span className={`status ${state}`}>{activeTab && state === "idle" ? `当前页：${activeTab.title || activeTab.url}` : state}</span>
        {mode === "local" ? <span className="badge-local">本机模式</span> : null}
        <span className="head-actions">
          <button className="nav" title="新对话" onClick={() => void newConversation()} disabled={running}>
            ＋
          </button>
          <button className="nav" title="历史" onClick={onOpenHistory}>
            ☰
          </button>
        </span>
      </div>
      <div className="agent-log" ref={listRef}>
        {entries.length === 0 ? <div className="hint">{mode === "local" ? "描述一个任务，Agent 可以操作浏览器、文件和命令。" : "问点什么，或让它打开链接查一查。"}</div> : null}
        {entries.map((entry) => (
          <div key={entry.key} className={`entry ${entry.kind} ${entry.error ? "error" : ""} ${entry.running ? "running" : ""}`}>
            {entry.kind === "file" ? (
              <button className="file-card" title={entry.path} onClick={() => entry.path && void window.oab.agent.reveal(entry.path)}>
                <span className="tool-dot">📄</span>
                <span className="file-name">{entry.text}</span>
                <span className="file-action">在 Finder 中显示</span>
              </button>
            ) : (
              <>
                {entry.kind === "tool" ? <span className="tool-dot">⚙</span> : null}
                {entry.kind === "handoff" ? <span className="tool-dot">✋</span> : null}
                {entry.kind === "blocked" ? <span className="tool-dot">🚫</span> : null}
                <span>{entry.text}</span>
              </>
            )}
          </div>
        ))}
      </div>
      <div className="agent-input">
        <input
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") submit();
          }}
          placeholder={running ? "Agent 正在执行…" : mode === "local" ? "让 Agent 去做（浏览器、文件、命令都可以）" : "问点什么，或让它打开链接查一查"}
          disabled={running}
        />
        {running ? (
          <button className="stop" onClick={() => void window.oab.agent.cancel()}>
            Stop
          </button>
        ) : (
          <button className="send" onClick={submit} disabled={!input.trim()}>
            Send
          </button>
        )}
      </div>
      <div className={`mode-switch ${running ? "disabled" : ""}`} title={running ? "任务运行中不能切换模式" : "模式在下发任务时生效"}>
        {(["chat", "local"] as const).map((value) => (
          <button key={value} className={mode === value ? "on" : ""} disabled={running} onClick={() => void switchMode(value)}>
            {MODE_LABEL[value]}
          </button>
        ))}
      </div>
    </div>
  );
});
