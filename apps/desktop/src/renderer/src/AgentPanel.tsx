import { useEffect, useRef, useState } from "react";
import type { AgentEvent, AgentMode, AgentState, TabSummary } from "../../shared/ipc";

interface Entry {
  key: number;
  kind: "user" | "agent" | "tool" | "handoff" | "mode" | "file" | "result";
  text: string;
  running?: boolean;
  error?: boolean;
  /** For file entries: the path to reveal. */
  path?: string;
}

const MODE_LABEL: Record<AgentMode, string> = { chat: "对话", local: "本机" };

const OUTCOME_LABEL = { done: "完成", cancelled: "已停止", failed: "失败" } as const;

// One summary line per task: outcome, elapsed time, tool calls, files produced.
function outcomeLine(outcome: keyof typeof OUTCOME_LABEL, task: { startedAt: number; tools: number; files: number }): string {
  const seconds = ((Date.now() - task.startedAt) / 1000).toFixed(1);
  const parts = [`${seconds}s`, `${task.tools} 次工具调用`];
  if (task.files) parts.push(`${task.files} 个文件`);
  return `${OUTCOME_LABEL[outcome]} · ${parts.join(" · ")}`;
}

// The agent sidebar: task input, conversation, tool-call stream, stop button.
export function AgentPanel({ activeTab }: { activeTab?: TabSummary }) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [state, setState] = useState<AgentState>("stopped");
  const [mode, setModeState] = useState<AgentMode>("chat");
  const [input, setInput] = useState("");
  const key = useRef(0);
  const pendingStarts = useRef(new Map<string, number>());
  const listRef = useRef<HTMLDivElement>(null);
  // Per-task counters for the result line.
  const task = useRef({ startedAt: 0, tools: 0, files: 0 });

  useEffect(() => {
    void window.oab.agent.state().then(setState);
    void window.oab.agent.mode().then(setModeState);
    const offState = window.oab.agent.onState(setState);
    const offMode = window.oab.agent.onMode(setModeState);
    const offEvent = window.oab.agent.onEvent((event: AgentEvent) => {
      const next: Entry[] = [];
      if (event.kind === "handoff") {
        next.push({ key: ++key.current, kind: "handoff", text: `${event.reason} 请你亲手完成这一步，然后告诉 Agent 继续。` });
      } else if (event.kind === "file") {
        task.current.files += 1;
        next.push({ key: ++key.current, kind: "file", text: event.path.split("/").pop() ?? event.path, path: event.path });
      } else if (event.kind === "tool") {
        if (event.phase === "start") task.current.tools += 1;
        const label = `${event.tool}${event.input ? ` ${event.input}` : ""}`;
        if (event.phase === "start") {
          const entryKey = ++key.current;
          pendingStarts.current.set(event.callId, entryKey);
          next.push({ key: entryKey, kind: "tool", text: label, running: true });
        } else {
          const startKey = pendingStarts.current.get(event.callId);
          pendingStarts.current.delete(event.callId);
          const finished = `${label} · ${event.durationMs ?? 0} ms${event.isError ? " (error)" : ""}`;
          if (startKey !== undefined) {
            // Replace the "running" row in place so each call is one line.
            setEntries((current) => current.map((entry) => (entry.key === startKey ? { ...entry, text: finished, running: false, error: event.isError } : entry)));
            return;
          }
          next.push({ key: ++key.current, kind: "tool", text: finished, error: event.isError });
        }
      } else if (event.kind === "message") {
        next.push({ key: ++key.current, kind: "agent", text: event.text.trim() });
      } else if (event.kind === "error") {
        next.push({ key: ++key.current, kind: "agent", text: event.message, error: true });
        next.push({ key: ++key.current, kind: "result", text: outcomeLine("failed", task.current), error: true });
      } else if (event.kind === "done") {
        next.push({ key: ++key.current, kind: "result", text: outcomeLine("done", task.current) });
      } else if (event.kind === "cancelled") {
        next.push({ key: ++key.current, kind: "result", text: outcomeLine("cancelled", task.current) });
      }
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
    setEntries((current) => [...current, { key: ++key.current, kind: "mode", text: next === "local" ? "已切换到本机模式：Agent 可以操作浏览器、读写文件、执行命令（终点动作仍由你完成）" : "已切换到对话模式：Agent 只能读取和浏览" }]);
  };

  const submit = () => {
    const text = input.trim();
    if (!text || running) return;
    setEntries((current) => [...current, { key: ++key.current, kind: "user", text }]);
    setInput("");
    task.current = { startedAt: Date.now(), tools: 0, files: 0 };
    void window.oab.agent.prompt(text);
  };

  return (
    <div className={`agent ${mode === "local" ? "local" : ""}`}>
      <div className="agent-head">
        <span className={`status ${state}`}>{state}</span>
        {mode === "local" ? <span className="badge-local">本机模式</span> : null}
        {activeTab ? <span className="context">Active tab: {activeTab.title || activeTab.url}</span> : null}
      </div>
      <div className="agent-log" ref={listRef}>
        {entries.length === 0 ? <div className="hint">Describe a task. The agent works in your active tab unless you name another one.</div> : null}
        {entries.map((entry) => (
          <div key={entry.key} className={`entry ${entry.kind} ${entry.error ? "error" : ""} ${entry.running ? "running" : ""}`}>
            {entry.kind === "tool" ? <span className="tool-dot">⚙</span> : null}
            {entry.kind === "handoff" ? <span className="tool-dot">✋</span> : null}
            {entry.kind === "file" ? (
              <button className="file-card" title={entry.path} onClick={() => void window.oab.agent.reveal(entry.path ?? "")}>
                <span className="tool-dot">📄</span>
                <span className="file-name">{entry.text}</span>
                <span className="file-action">在 Finder 中显示</span>
              </button>
            ) : (
              <span>{entry.text}</span>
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
          placeholder={running ? "Agent is working…" : mode === "local" ? "让 Agent 去做（浏览器、文件、命令都可以）" : "问点什么，或让它打开链接查一查"}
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
}
