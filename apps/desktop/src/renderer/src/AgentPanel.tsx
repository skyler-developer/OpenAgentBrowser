import { useEffect, useRef, useState } from "react";
import type { AgentEvent, AgentState, TabSummary } from "../../shared/ipc";

interface Entry {
  key: number;
  kind: "user" | "agent" | "tool";
  text: string;
  running?: boolean;
  error?: boolean;
}

// The agent sidebar: task input, conversation, tool-call stream, stop button.
export function AgentPanel({ activeTab }: { activeTab?: TabSummary }) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [state, setState] = useState<AgentState>("stopped");
  const [input, setInput] = useState("");
  const key = useRef(0);
  const pendingStarts = useRef(new Map<string, number>());
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void window.oab.agent.state().then(setState);
    const offState = window.oab.agent.onState(setState);
    const offEvent = window.oab.agent.onEvent((event: AgentEvent) => {
      const next: Entry[] = [];
      if (event.kind === "tool") {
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
      }
      if (next.length) setEntries((current) => [...current, ...next]);
    });
    return () => {
      offState();
      offEvent();
    };
  }, []);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [entries]);

  const running = state === "running";

  const submit = () => {
    const text = input.trim();
    if (!text || running) return;
    setEntries((current) => [...current, { key: ++key.current, kind: "user", text }]);
    setInput("");
    void window.oab.agent.prompt(text);
  };

  return (
    <div className="agent">
      <div className="agent-head">
        <span className={`status ${state}`}>{state}</span>
        {activeTab ? <span className="context">Active tab: {activeTab.title || activeTab.url}</span> : null}
      </div>
      <div className="agent-log" ref={listRef}>
        {entries.length === 0 ? <div className="hint">Describe a task. The agent works in your active tab unless you name another one.</div> : null}
        {entries.map((entry) => (
          <div key={entry.key} className={`entry ${entry.kind} ${entry.error ? "error" : ""} ${entry.running ? "running" : ""}`}>
            {entry.kind === "tool" ? <span className="tool-dot">⚙</span> : null}
            <span>{entry.text}</span>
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
          placeholder={running ? "Agent is working…" : "Ask the agent to do something"}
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
    </div>
  );
}
