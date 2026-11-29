import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import type { RefObject } from "react";
import type { AgentEvent, AgentMode, AgentState, TabSummary } from "../../shared/ipc";
import { Markdown } from "./Markdown";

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

/** A stored task, replayed into the panel when the user picks it in the history drawer.
 * `sessionFile` is absent for tasks recorded before the agent wrote a session. */
export interface ReplayTask {
  sessionFile?: string;
  prompt: string;
  mode: AgentMode;
  outcome?: "done" | "cancelled" | "failed";
  startedAt: string;
  events: AgentEvent[];
}

export interface AgentPanelHandle {
  /** Enters a stored conversation: replays it into the log and continues the same session on the next prompt. */
  continueConversation(task: ReplayTask): void;
}

const MODE_LABEL: Record<AgentMode, string> = { chat: "对话", local: "本机" };

const OUTCOME_LABEL = { done: "完成", cancelled: "已停止", failed: "失败" } as const;

/** Friendly one-line summaries for the tool-step blocks (A3). */
const TOOL_LABEL: Record<string, string> = {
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

/** Shared tool-detail block: friendly name, raw tool name, arguments and (end events) the result.
 * `{}` / `[]` from a no-argument tool reads as "(无参数)" instead of a confusing empty object. */
function toolDetail(tool: string | undefined, input: string | undefined, output?: string): string {
  const empty = !input || /^\s*(\{\s*\}|\[\s*\])\s*$/.test(input);
  const lines = [`${TOOL_LABEL[tool ?? ""] ?? tool ?? ""}（${tool ?? ""}）`, `参数：${empty ? "（无参数）" : input}`];
  if (output) lines.push(`结果：${output}`);
  return lines.join("\n");
}

/** Compact token totals for the footer: 12.3k in / 0.8k out. */
function formatTokens(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}k`;
  return String(count);
}

interface TaskCounters {
  startedAt: number;
  tools: number;
  files: number;
}

/** One summary line per task: outcome, elapsed time (when known), tool calls, files produced.
 * `startedAt` stays 0 for prompts sent outside the panel (e.g. straight through the agent API). */
function outcomeLine(outcome: keyof typeof OUTCOME_LABEL, task: TaskCounters): string {
  const parts: string[] = [];
  if (task.startedAt > 0) parts.push(`${((Date.now() - task.startedAt) / 1000).toFixed(1)}s`);
  parts.push(`${task.tools} 次工具调用`);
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

/** Rebuilds panel entries from a stored task: prompt, mode line, tool rows and messages.
 * Tool start events are skipped because the end event carries the duration and output.
 * Closing rows (`done`/`cancelled`) are skipped too: the mode line already states the outcome,
 * and a replayed history should end on the conversation itself, not on task bookkeeping. */
function replayEntries(task: ReplayTask): { entries: Entry[]; usage: { input: number; output: number } } {
  const key = { current: 0 };
  const counters: TaskCounters = { startedAt: 0, tools: 0, files: 0 };
  const usage = { input: 0, output: 0 };
  // Tool inputs only exist on start events; pair them by callId so replayed rows still expand to content.
  const inputs = new Map(task.events.flatMap((event) => (event.kind === "tool" && event.phase === "start" ? [[event.callId, event.input] as const] : [])));
  const entries: Entry[] = [
    { key: ++key.current, kind: "user", text: task.prompt },
    {
      key: ++key.current,
      kind: "mode",
      text: `${MODE_LABEL[task.mode]} · ${task.outcome ? OUTCOME_LABEL[task.outcome] : "未完成"} · ${new Date(task.startedAt).toLocaleString()}`,
    },
  ];
  for (const event of task.events) {
    if (event.kind === "usage") {
      usage.input += event.input;
      usage.output += event.output;
      continue;
    }
    if (event.kind === "session" || event.kind === "done" || event.kind === "cancelled") continue;
    if (event.kind === "tool") {
      if (event.phase === "start") continue;
      const input = inputs.get(event.callId);
      entries.push(...entriesFor(event, key, counters).map((entry) => (input === undefined ? entry : { ...entry, input })));
      continue;
    }
    entries.push(...entriesFor(event, key, counters));
  }
  // A task without a session cannot be resumed, so the next prompt starts fresh; say so once.
  if (!task.sessionFile) {
    entries.push({ key: ++key.current, kind: "mode", text: "该任务没有保存会话记录，新的提问会开启新对话。" });
  }
  return { entries, usage };
}

type Block = { kind: "single"; entry: Entry } | { kind: "tools"; key: number; entries: Entry[] };

/** Consecutive tool rows collapse into one 执行步骤 block, so long tasks read as a few summaries
 * instead of a wall of rows (Tabbit's aggregation; finished groups close themselves). */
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

/** 11px file badge: the extension (or a generic glyph) instead of an emoji icon. */
function fileBadge(name: string): string {
  const ext = /\.([a-z0-9]{1,5})$/i.exec(name)?.[1];
  return ext ? ext.toUpperCase().slice(0, 4) : "文件";
}

const BOUNCE_LIMIT = 60;

/** macOS-style rubber band on the conversation log: a wheel past either end drags the rows with a
 * damped offset (`--elastic`) and they spring back when the gesture stops. Rows are translated
 * rather than the container, so the scrollbar, the scroll position and auto-follow stay untouched. */
function useElasticScroll(ref: RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let raw = 0;
    let settleTimer = 0;

    const paint = () => {
      // `raw` is signed like the wheel deltas, so it is negated: at the top the rows follow the
      // gesture downward, at the bottom they lead it upward.
      node.style.setProperty("--elastic", `${-BOUNCE_LIMIT * Math.tanh(raw / BOUNCE_LIMIT)}px`);
    };
    const settle = () => {
      raw = 0;
      node.dataset.elastic = "settling";
      paint();
      settleTimer = window.setTimeout(() => node.removeAttribute("data-elastic"), 260);
    };

    const onWheel = (event: WheelEvent) => {
      if (reduced.matches || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      const atTop = node.scrollTop <= 0;
      const atBottom = node.scrollTop >= node.scrollHeight - node.clientHeight - 1;
      // Which sign the offset may take here: negative at the top, positive at the bottom.
      const edge = atTop ? -1 : atBottom ? 1 : 0;
      const outward = edge !== 0 && Math.sign(event.deltaY) === edge;
      if (!outward && raw === 0) return;
      event.preventDefault();
      node.removeAttribute("data-elastic");
      window.clearTimeout(settleTimer);
      raw += event.deltaY * 0.5;
      // Wheeling back toward the edge only unwinds the band; it never invert it.
      raw = edge < 0 ? Math.min(0, raw) : Math.max(0, raw);
      paint();
      // Trackpads keep firing after the finger lifts; a short idle gap means the gesture is over.
      settleTimer = window.setTimeout(settle, 120);
    };

    node.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      node.removeEventListener("wheel", onWheel);
      window.clearTimeout(settleTimer);
    };
  }, [ref]);
}

// The agent sidebar (panel UI v1): Chrome-calibre spacing scale, markdown for both sides of the
// conversation, aggregated step blocks, a two-row composer/status bar, and a log that stops
// auto-scrolling once the reader scrolls up.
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
  const [now, setNow] = useState(() => Date.now());
  const [groupOverrides, setGroupOverrides] = useState<ReadonlyMap<number, boolean>>(new Map());
  const [atBottom, setAtBottom] = useState(true);
  const key = useRef(0);
  const pendingStarts = useRef(new Map<string, number>());
  const listRef = useRef<HTMLDivElement>(null);
  useElasticScroll(listRef);
  const atBottomRef = useRef(true);
  const task = useRef<TaskCounters>({ startedAt: 0, tools: 0, files: 0 });
  /** Set when the user chose "continue conversation" in the history: the next prompt resumes it. */
  const resumeRef = useRef<string | undefined>(undefined);
  const composerRef = useRef<HTMLInputElement>(null);
  // Replays ask for the composer in an effect: the drawer that triggered them unmounts in the same
  // commit and would otherwise take focus back as it goes away.
  const [focusSeq, setFocusSeq] = useState(0);

  useEffect(() => {
    if (!focusSeq) return;
    // Next frame: the new-tab search box mounts in the same commit (its overlay closes with the
    // replay) and autofocuses, so a synchronous focus here would be stolen right after.
    const frame = requestAnimationFrame(() => composerRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [focusSeq]);

  useImperativeHandle(ref, () => ({
    continueConversation(task) {
      resumeRef.current = task.sessionFile;
      const replayed = replayEntries(task);
      // Keys continue after the replay so later live events never collide with replayed rows.
      key.current = replayed.entries.reduce((max, entry) => Math.max(max, entry.key), 0);
      setEntries(replayed.entries);
      setUsage(replayed.usage);
      setExpanded(new Set());
      setGroupOverrides(new Map());
      atBottomRef.current = true;
      // Land in the conversation ready to type, since picking a task already means "进入这个会话".
      setFocusSeq((seq) => seq + 1);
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
              entry.key === startKey ? { ...entry, text: ended.text, running: false, error: ended.error, output: ended.output, durationMs: ended.durationMs } : entry,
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

  // Live elapsed time for running tool rows.
  useEffect(() => {
    if (!entries.some((entry) => entry.kind === "tool" && entry.running)) return;
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [entries]);

  // Follow the tail only while the reader is at the bottom; scrolling up never yanks the view.
  useEffect(() => {
    if (!atBottomRef.current) return;
    const frame = requestAnimationFrame(() => listRef.current?.scrollTo({ top: listRef.current.scrollHeight }));
    return () => cancelAnimationFrame(frame);
  }, [entries]);

  const onScroll = () => {
    const element = listRef.current;
    if (!element) return;
    const near = element.scrollHeight - element.scrollTop - element.clientHeight < 48;
    atBottomRef.current = near;
    setAtBottom(near);
  };

  const jumpToBottom = () => {
    const element = listRef.current;
    if (!element) return;
    element.scrollTo({ top: element.scrollHeight, behavior: "smooth" });
    atBottomRef.current = true;
    setAtBottom(true);
  };

  const running = state === "running";
  const needle = query.trim().toLowerCase();
  const visible = useMemo(() => (needle ? entries.filter((entry) => entry.text.toLowerCase().includes(needle)) : entries), [entries, needle]);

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
    setGroupOverrides(new Map());
    resumeRef.current = undefined;
  };

  const submit = () => {
    const text = input.trim();
    if (!text || running) return;
    setEntries((current) => [...current, { key: ++key.current, kind: "user", text }]);
    setInput("");
    task.current = { startedAt: Date.now(), tools: 0, files: 0 };
    atBottomRef.current = true;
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

  const statusText = state === "stopped" ? "未开始" : running ? "执行中" : activeTab ? `当前页 · ${activeTab.title || activeTab.url}` : "就绪";

  const renderEntry = (entry: Entry) => {
    switch (entry.kind) {
      case "user":
      case "agent":
        return (
          <div key={entry.key} className={`entry ${entry.kind} ${entry.error ? "error" : ""}`}>
            <Markdown text={entry.text} />
          </div>
        );
      case "file":
        return (
          <div key={entry.key} className="entry file">
            <button className="file-card" title={entry.path} aria-label={`在 Finder 中显示 ${entry.text}`} onClick={() => entry.path && void window.oab.agent.reveal(entry.path)}>
              <span className="file-badge">{fileBadge(entry.text)}</span>
              <span className="file-name">{entry.text}</span>
              <span className="file-action">在 Finder 中显示</span>
            </button>
          </div>
        );
      case "handoff":
        return (
          <div key={entry.key} className="entry handoff">
            <span className="entry-tag">需你接手</span>
            <span>{entry.text}</span>
          </div>
        );
      case "blocked":
        return (
          <div key={entry.key} className="entry blocked">
            <span className="entry-tag">已拦截</span>
            <span>{entry.text}</span>
          </div>
        );
      case "result":
        return (
          <div key={entry.key} className={`entry result ${entry.error ? "error" : ""}`}>
            <span className="result-dot" aria-hidden />
            <span>{entry.text}</span>
          </div>
        );
      case "mode":
        return (
          <div key={entry.key} className="entry mode">
            {entry.text}
          </div>
        );
      case "tool":
        return null;
    }
  };

  return (
    <div className={`agent ${mode === "local" ? "local" : ""}`}>
      <div className="agent-head">
        <span className={`status ${state}`} title={statusText}>
          {statusText}
        </span>
        {mode === "local" ? <span className="badge-local">本机</span> : null}
        <span className="head-actions">
          <button className={`nav ${searchOpen ? "on" : ""}`} title="搜索对话" aria-label="搜索对话" aria-pressed={searchOpen} onClick={() => setSearchOpen((open) => !open)}>
            ⌕
          </button>
          <button className="nav" title="新对话" aria-label="新对话" onClick={() => void newConversation()} disabled={running}>
            +
          </button>
          <button className="nav" title="历史" aria-label="历史任务" onClick={onOpenHistory}>
            ☰
          </button>
        </span>
      </div>
      {searchOpen ? (
        <div className="agent-search">
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                setQuery("");
                setSearchOpen(false);
              }
            }}
            placeholder="搜索对话内容"
            aria-label="搜索对话内容"
            spellCheck={false}
            autoFocus
          />
          <span className="hint" aria-live="polite">
            {needle ? `${visible.length} 条` : ""}
          </span>
        </div>
      ) : null}
      {/* The viewport clips the rubber band so translated rows never paint over the head or composer. */}
      <div className="agent-log-viewport">
        <div className="agent-log" role="log" aria-live="polite" aria-relevant="additions" aria-busy={running} ref={listRef} onScroll={onScroll}>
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
            if (block.kind === "single") return renderEntry(block.entry);
            const groupRunning = block.entries.some((entry) => entry.running);
            const open = groupOverrides.get(block.key) ?? groupRunning;
            const startedAt = Math.min(...block.entries.map((entry) => entry.startedAt ?? now));
            const totalMs = block.entries.reduce((sum, entry) => sum + (entry.durationMs ?? 0), 0);
            const meta = groupRunning ? `${((now - startedAt) / 1000).toFixed(1)}s` : totalMs > 0 ? `${(totalMs / 1000).toFixed(1)}s` : "";
            return (
              <div key={`group-${block.key}`} className={`tool-group ${open ? "" : "collapsed"}`} aria-live="off">
                <button
                  className="tool-group-head"
                  onClick={() =>
                    setGroupOverrides((previous) => {
                      const next = new Map(previous);
                      next.set(block.key, !open);
                      return next;
                    })
                  }
                  aria-expanded={open}
                  title="展开/收起执行步骤"
                >
                  <span className={`dot ${groupRunning ? "spin" : "done"}`} aria-hidden />
                  <span className="tool-group-title">执行步骤 · {block.entries.length} 步</span>
                  <span className="tool-group-meta">{meta}</span>
                  <span className="caret" aria-hidden>
                    {open ? "▾" : "▸"}
                  </span>
                </button>
                <div className="tool-group-body">
                  {block.entries.map((entry) => (
                    <div key={entry.key} className={`entry tool ${entry.error ? "error" : ""} ${entry.running ? "running" : ""} ${expanded.has(entry.key) ? "expanded" : ""}`}>
                      <button className="tool-block" onClick={() => toggleExpanded(entry.key)} aria-expanded={expanded.has(entry.key)} title="展开/收起参数与结果">
                        <span className={`dot ${entry.running ? "spin" : entry.error ? "fail" : "done"}`} aria-hidden />
                        <span className="tool-text">{entry.running ? `${entry.text} · ${((now - (entry.startedAt ?? now)) / 1000).toFixed(1)}s` : entry.text}</span>
                        <span className="tool-chip">{entry.tool}</span>
                        <span className="caret" aria-hidden>
                          {expanded.has(entry.key) ? "▾" : "▸"}
                        </span>
                      </button>
                      <pre className="tool-detail" aria-label="工具参数与结果" tabIndex={0}>
                        {toolDetail(entry.tool, entry.input, entry.output)}
                      </pre>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
          {/* Scrollable blank tail: reaching the true end is visually obvious. */}
          {entries.length > 0 ? <div className="agent-tail" aria-hidden /> : null}
        </div>
      </div>
      {!atBottom && entries.length > 0 ? (
        <button className="jump-bottom" aria-label="回到底部" onClick={jumpToBottom}>
          回到底部
        </button>
      ) : null}
      <div className="agent-input">
        <input
          ref={composerRef}
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") submit();
          }}
          placeholder={running ? "执行中…可先写下来" : "输入任务，让 Agent 去做"}
          aria-label="输入任务"
        />
        {running ? (
          <button className="stop" title="停止当前任务" onClick={() => void window.oab.agent.cancel()}>
            停止
          </button>
        ) : (
          <button className="send" title="发送（Enter）" onClick={submit} disabled={!input.trim()}>
            发送
          </button>
        )}
      </div>
      <div className="agent-bar">
        <div className="mode-switch" role="group" aria-label="权限模式" title={running ? "任务运行中不能切换模式" : "模式在下发任务时生效"}>
          {(["chat", "local"] as const).map((value) => (
            <button key={value} className={mode === value ? "on" : ""} aria-pressed={mode === value} disabled={running} onClick={() => void switchMode(value)}>
              {MODE_LABEL[value]}
            </button>
          ))}
        </div>
        <div className="agent-foot">
          <span className="agent-model" title="当前模型（设置页可改）">
            {model || "未配置模型"}
          </span>
          {usage.input + usage.output > 0 ? (
            <span className="agent-tokens" title="本对话累计 token">
              {formatTokens(usage.input)} in / {formatTokens(usage.output)} out
            </span>
          ) : null}
        </div>
      </div>
    </div>
  );
});
