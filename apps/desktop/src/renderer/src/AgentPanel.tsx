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
  /** Tool entries: raw tool name + arguments for the expanded detail (A3). */
  tool?: string;
  input?: string;
  output?: string;
  /** Tool rows: finished duration (ms) for group totals. */
  durationMs?: number;
  /** Tool rows: start timestamp for the live elapsed timer while running. */
  startedAt?: number;
}

export interface AgentPanelHandle {
  /** Loads a stored conversation; the next prompt continues it. */
  continueConversation(sessionFile: string): void;
}

const MODE_LABEL: Record<AgentMode, string> = { chat: "对话", local: "本机" };

const OUTCOME_LABEL = { done: "完成", cancelled: "已停止", failed: "失败" } as const;

/** Friendly one-line summaries for the tool-step blocks (A3; Tabbit's "已完成网页搜索 ⌄" form). */
export const TOOL_LABEL: Record<string, string> = {
  browser_navigate: "打开网页",
  browser_click: "点击页面元素",
  browser_type: "填写内容",
  browser_extract_text: "读取网页内容",
  browser_screenshot: "网页截图",
  web_search: "网页搜索",
  bash: "执行命令",
  read: "读取文件",
  write: "写入文件",
  list_tabs: "查看标签页",
};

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
      // The row keeps a friendly summary; the raw tool call lives in the always-present detail node
      // (CSS-hidden when collapsed) so the row stays verifiable and the expansion has real content.
      if (event.phase === "start") {
        task.tools += 1;
        return [{ key: ++key.current, kind: "tool", text: TOOL_LABEL[event.tool] ?? event.tool, running: true, tool: event.tool, input: event.input, startedAt: Date.now() }];
      }
      return [
        {
          key: ++key.current,
          kind: "tool",
          text: `${TOOL_LABEL[event.tool] ?? event.tool} · ${event.durationMs ?? 0} ms${event.isError ? " (error)" : ""}`,
          error: event.isError,
          tool: event.tool,
          output: event.output,
          durationMs: event.durationMs,
        },
      ];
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
    case "usage":
    case "session":
      return [];
  }
}

/** Shared tool-detail block: friendly name, raw tool name, arguments and (end events) the result.
 * `{}` / `[]` from a no-argument tool reads as "(无参数)" instead of a confusing empty object. */
export function toolDetail(tool: string | undefined, input: string | undefined, output?: string): string {
  const empty = !input || /^\s*(\{\s*\}|\[\s*\])\s*$/.test(input);
  const lines = [`${TOOL_LABEL[tool ?? ""] ?? tool ?? ""}（${tool ?? ""}）`, `参数：${empty ? "（无参数）" : input}`];
  if (output) lines.push(`结果：${output}`);
  return lines.join("\n");
}

/** Compact token totals for the footer badge: 12.3k in / 0.8k out. */
function formatTokens(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}k`;
  return String(count);
}

type Block = { kind: "single"; entry: Entry } | { kind: "tools"; key: number; entries: Entry[] };

/** Consecutive tool rows collapse into one "执行步骤" block (Tabbit's aggregation), so long tasks
 * read as a few summaries instead of a wall of rows. */
function groupEntries(entries: Entry[]): Block[] {
  const blocks: Block[] = [];
  let tools: Entry[] = [];
  const flush = () => {
    if (tools.length) blocks.push({ kind: "tools", key: tools[0]!.key, entries: tools });
    tools = [];
  };
  for (const entry of entries) {
    if (entry.kind === "tool") tools.push(entry);
    else {
      flush();
      blocks.push({ kind: "single", entry });
    }
  }
  flush();
  return blocks;
}

// The agent sidebar (matrix A1–A7): resizable, top actions (new / history / search), aggregated
// tool-step blocks, model + token footer, state-aware input placeholder, and empty-state suggestions.
export const AgentPanel = forwardRef<
  AgentPanelHandle,
  { activeTab?: TabSummary; model: string; onOpenHistory: () => void; onPromptSent: () => void }
>(function AgentPanel({ activeTab, model, onOpenHistory, onPromptSent }, ref) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [state, setState] = useState<AgentState>("stopped");
  const [mode, setModeState] = useState<AgentMode>("chat");
  const [input, setInput] = useState("");
  const [usage, setUsage] = useState({ input: 0, output: 0 });
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(new Set());
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  /** Ticks while a tool is running so its row shows a live elapsed time. */
  const [now, setNow] = useState(() => Date.now());
  /** Per-group expand overrides; groups default open while running, closed once finished. */
  const [groupOverrides, setGroupOverrides] = useState<ReadonlyMap<number, boolean>>(new Map());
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
      if (event.kind === "usage") {
        setUsage((current) => ({ input: current.input + event.input, output: current.output + event.output }));
        return;
      }
      if (event.kind === "tool" && event.phase === "end") {
        const startKey = pendingStarts.current.get(event.callId);
        pendingStarts.current.delete(event.callId);
        if (startKey !== undefined) {
          // Replace the "running" row in place so each call is one line; keep the start's detail.
          const ended = entriesFor(event, { current: 0 }, { startedAt: 0, tools: 0, files: 0 })[0]!;
          setEntries((current) =>
            current.map((entry) =>
              entry.key === startKey
                ? { ...entry, text: ended.text, running: false, error: ended.error, output: ended.output, durationMs: ended.durationMs }
                : entry,
            ),
          );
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

  useEffect(() => {
    if (!entries.some((entry) => entry.kind === "tool" && entry.running)) return;
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [entries]);

  const running = state === "running";
  const needle = query.trim().toLowerCase();
  const visible = needle ? entries.filter((entry) => entry.text.toLowerCase().includes(needle)) : entries;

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
    setUsage({ input: 0, output: 0 });
    setExpanded(new Set());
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

  const toggleExpanded = (entryKey: number) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(entryKey)) next.delete(entryKey);
      else next.add(entryKey);
      return next;
    });
  };

  return (
    <div className={`agent ${mode === "local" ? "local" : ""}`}>
      <div className="agent-head">
        <span className={`status ${state}`}>{activeTab && state === "idle" ? `当前页：${activeTab.title || activeTab.url}` : state}</span>
        {mode === "local" ? <span className="badge-local">本机模式</span> : null}
        <span className="head-actions">
          <button className={`nav ${searchOpen ? "on" : ""}`} title="搜索对话" onClick={() => setSearchOpen((open) => !open)}>
            ⌕
          </button>
          <button className="nav" title="新对话" onClick={() => void newConversation()} disabled={running}>
            ＋
          </button>
          <button className="nav" title="历史" onClick={onOpenHistory}>
            ☰
          </button>
        </span>
      </div>
      {searchOpen ? (
        <div className="agent-search">
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索对话内容" spellCheck={false} autoFocus />
          <span className="hint">{needle ? `${visible.length} 条` : ""}</span>
        </div>
      ) : null}
      <div className="agent-log" ref={listRef}>
        {entries.length === 0 ? (
          <div className="agent-empty">
            <p>{mode === "local" ? "描述一个任务，Agent 可以操作浏览器、文件和命令。" : "问点什么，或让它打开链接查一查。"}</p>
            <div className="agent-chips">
              <button className="chip" onClick={() => setInput("总结当前页面，并列出关键结论。")}>
                总结当前页
              </button>
              <button className="chip" onClick={() => setInput("解释我在页面上选中的内容。")}>
                解释选中内容
              </button>
            </div>
          </div>
        ) : null}
        {groupEntries(visible).map((block) => {
          if (block.kind === "single") {
            const entry = block.entry;
            return (
              <div key={entry.key} className={`entry ${entry.kind} ${entry.error ? "error" : ""} ${entry.running ? "running" : ""}`}>
                {entry.kind === "file" ? (
                  <button className="file-card" title={entry.path} onClick={() => entry.path && void window.oab.agent.reveal(entry.path)}>
                    <span className="tool-dot">📄</span>
                    <span className="file-name">{entry.text}</span>
                    <span className="file-action">在 Finder 中显示</span>
                  </button>
                ) : (
                  <>
                    {entry.kind === "handoff" ? <span className="tool-dot">✋</span> : null}
                    {entry.kind === "blocked" ? <span className="tool-dot">🚫</span> : null}
                    <span>{entry.text}</span>
                  </>
                )}
              </div>
            );
          }
          const groupRunning = block.entries.some((entry) => entry.running);
          const open = groupOverrides.get(block.key) ?? groupRunning;
          const startedAt = Math.min(...block.entries.map((entry) => entry.startedAt ?? now));
          const totalMs = block.entries.reduce((sum, entry) => sum + (entry.durationMs ?? 0), 0);
          const meta = groupRunning
            ? `${((now - startedAt) / 1000).toFixed(1)}s`
            : totalMs > 0
              ? `${(totalMs / 1000).toFixed(1)}s`
              : "";
          return (
            <div key={`group-${block.key}`} className={`tool-group ${open ? "" : "collapsed"}`}>
              <button
                className="tool-group-head"
                onClick={() =>
                  setGroupOverrides((previous) => {
                    const next = new Map(previous);
                    next.set(block.key, !open);
                    return next;
                  })
                }
                title="展开/收起执行步骤"
              >
                <span className="tool-dot">{groupRunning ? "◌" : "✓"}</span>
                <span className="tool-group-title">执行步骤 · {block.entries.length} 步</span>
                <span className="tool-group-meta">{meta}</span>
                <span className="tool-caret">{open ? "⌃" : "⌄"}</span>
              </button>
              <div className="tool-group-body">
                {block.entries.map((entry) => (
                  <div key={entry.key} className={`entry tool ${entry.error ? "error" : ""} ${entry.running ? "running" : ""} ${expanded.has(entry.key) ? "expanded" : ""}`}>
                    <button className="tool-block" onClick={() => toggleExpanded(entry.key)} title="展开/收起参数与结果">
                      <span className="tool-dot">{entry.running ? "◌" : "✓"}</span>
                      <span className="tool-text">
                        {entry.running
                          ? `${entry.text} · ${((now - (entry.startedAt ?? now)) / 1000).toFixed(1)}s`
                          : entry.text}
                      </span>
                      <span className="tool-chip">{entry.tool}</span>
                      <span className="tool-caret">{expanded.has(entry.key) ? "⌃" : "⌄"}</span>
                    </button>
                    <pre className="tool-detail">{toolDetail(entry.tool, entry.input, entry.output)}</pre>
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </div>
      <div className="agent-input">
        <input
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") submit();
          }}
          placeholder={running ? "Agent 正在执行…（可先写下来，结束后发送）" : state === "stopped" ? "输入任务开始使用 Agent" : mode === "local" ? "让 Agent 去做（浏览器、文件、命令都可以）" : "问点什么，或让它打开链接查一查"}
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
      <div className="agent-foot">
        <span className="agent-model" title="当前模型（设置页可改）">
          {model || "未配置模型"}
          {usage.input + usage.output > 0 ? ` · ${formatTokens(usage.input)} in / ${formatTokens(usage.output)} out` : ""}
        </span>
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
