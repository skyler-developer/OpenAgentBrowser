import { forwardRef, useCallback, useEffect, useEffectEvent, useImperativeHandle, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { AgentEvent, AgentMode, AgentState, ConversationDetail, TabSummary } from "../../shared/ipc";
import { copyText, Markdown } from "./Markdown";
import productLogo from "./assets/product-logo.png";

interface Entry {
  key: number;
  kind: "user" | "agent" | "tool" | "handoff" | "mode" | "file" | "result" | "blocked";
  text: string;
  running?: boolean;
  incomplete?: boolean;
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
  /** Agent rows: text is still streaming in; the caret shows and the final `message` replaces it. */
  streaming?: boolean;
}

export interface AgentPanelHandle {
  /** Enter a stored conversation and resume its session on the next prompt. */
  continueConversation(conversation: ConversationDetail): void;
  /** Focus after the parent has dismissed any overlay. */
  focusComposer(): void;
}

const MODE_LABEL: Record<AgentMode, string> = { chat: "对话", local: "本机" };
const SEARCH_MODIFIER = navigator.platform.startsWith("Mac") ? "Meta" : "Control";
const SEARCH_SUGGEST_DELAY_MS = 250;
const MODE_MENU_EXIT_MS = 120;

const ICON_PATH = {
  new: "M4 5h16v14H4zM12 8v8M8 12h8",
  history: "M3 12a9 9 0 1 0 2.6-6.4L3 8m0-4v4h4m5 0v4l3 2",
  panelLeft: "M3 5.5A1.5 1.5 0 0 1 4.5 4h15A1.5 1.5 0 0 1 21 5.5v13a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5Zm6-1.5v16",
  search: "M16 16l4 4M18 11a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z",
  expand: "M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5",
  collapse: "M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5",
  copy: "M8 8h12v12H8zM4 16V4h12",
  check: "m5 12 4 4L19 6",
  link: "M9 15l6-6M7 17H5a4 4 0 0 1 0-8h4M17 7h2a4 4 0 0 1 0 8h-4",
  page: "M4 5h16v14H4zM4 9h16",
  chat: "M6 5h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-7l-5 4v-4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z",
  local: "M3 5h18v12H3zM8 21h8m-4-4v4",
  down: "m6 9 6 6 6-6",
  send: "M12 19V5m-5 5 5-5 5 5",
} as const;

function PanelIcon({ name }: { name: keyof typeof ICON_PATH | "stop" }) {
  return (
    <svg className="panel-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {name === "stop" ? <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none" /> : <path d={ICON_PATH[name]} />}
    </svg>
  );
}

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
          text: `${TOOL_LABEL[event.tool] ?? event.tool} · ${event.durationMs ?? 0} ms${event.isError ? " · 失败" : ""}`,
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
    case "text_delta":
    case "usage":
    case "session":
      return [];
  }
}

/** Replay retained turns in order. Each turn already shows its outcome, so omit closing result rows. */
function replayEntries(conversation: ConversationDetail) {
  const key = { current: 0 };
  const usage = { input: 0, output: 0 };
  const entries: Entry[] = [];
  for (const turn of conversation.turns) {
    const counters: TaskCounters = { startedAt: 0, tools: 0, files: 0 };
    const inputs = new Map<string, string | undefined>();
    entries.push(
      { key: ++key.current, kind: "user", text: turn.text },
      {
        key: ++key.current,
        kind: "mode",
        text: `${MODE_LABEL[turn.mode]} · ${turn.outcome ? OUTCOME_LABEL[turn.outcome] : "未完成"} · ${new Date(turn.startedAt).toLocaleString()}`,
      },
    );
    for (const event of turn.events) {
      if (event.kind === "usage") {
        usage.input += event.input;
        usage.output += event.output;
        continue;
      }
      if (event.kind === "session" || event.kind === "done" || event.kind === "cancelled") continue;
      if (event.kind === "tool") {
        if (event.phase === "start") {
          inputs.set(event.callId, event.input);
        } else {
          entries.push(...entriesFor(event, key, counters).map((entry) => ({ ...entry, input: inputs.get(event.callId) })));
        }
        continue;
      }
      entries.push(...entriesFor(event, key, counters).filter((entry) => entry.kind !== "result"));
    }
  }
  if (!conversation.sessionFile) {
    entries.push({ key: ++key.current, kind: "mode", text: "该任务没有保存会话记录，新的提问会开启新对话。" });
  }
  return { entries, usage, lastKey: key.current };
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

// The sidebar follows the conversation tail only while the reader is at the bottom.
export const AgentPanel = forwardRef<
  AgentPanelHandle,
  { activeTab?: TabSummary; model: string; panelWidth: number; variant?: "sidebar" | "newTab"; onPanelWidthChange: (width: number) => void; historyOpen: boolean; onToggleHistory: (trigger: HTMLButtonElement) => void; onPromptSent: () => void; inert?: boolean }
>(function AgentPanel({ activeTab, model, panelWidth, variant = "sidebar", onPanelWidthChange, historyOpen, onToggleHistory, onPromptSent, inert = false }, ref) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [state, setState] = useState<AgentState | null>(null);
  const [actionPending, setActionPending] = useState<"submit" | "reset" | "mode" | "search" | null>(null);
  const [stopPending, setStopPending] = useState(false);
  const [status, setStatus] = useState("");
  const [actionError, setActionError] = useState("");
  const [initialRetry, setInitialRetry] = useState(0);
  const actionLock = useRef(false);
  const stopLock = useRef(false);
  const mounted = useRef(false);
  const [mode, setModeState] = useState<AgentMode>("chat");
  const [modeReady, setModeReady] = useState(false);
  const [input, setInput] = useState("");
  const [composerActionsDismissed, setComposerActionsDismissed] = useState(false);
  const [composerComposing, setComposerComposing] = useState(false);
  const [completions, setCompletions] = useState<{ tabId: string; draft: string; rows: string[] } | null>(null);
  const [usage, setUsage] = useState({ input: 0, output: 0 });
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(new Set());
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const [groupOverrides, setGroupOverrides] = useState<ReadonlyMap<number, boolean>>(new Map());
  const [atBottom, setAtBottom] = useState(true);
  const [modeOpen, setModeOpen] = useState(false);
  const [modeClosing, setModeClosing] = useState(false);
  const [copiedKey, setCopiedKey] = useState<number | null>(null);
  const key = useRef(0);
  const pendingStarts = useRef(new Map<string, number>());
  // Key of the agent row that streamed text is accumulating into, or null before the first delta.
  const streamingKey = useRef<number | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const atBottomRef = useRef(true);
  const task = useRef<TaskCounters>({ startedAt: 0, tools: 0, files: 0 });
  /** The next prompt resumes the selected file, or starts fresh if it was never saved. */
  const resumeRef = useRef<string | null | undefined>(undefined);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const bingActionRef = useRef<HTMLButtonElement>(null);
  const searchTriggerRef = useRef<HTMLButtonElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const modeSwitchRef = useRef<HTMLDivElement>(null);
  const modeTriggerRef = useRef<HTMLButtonElement>(null);
  const modeMenuRef = useRef<HTMLDivElement>(null);
  const modeExitTimer = useRef<number | null>(null);
  const searchPosition = useRef({ top: 0, atBottom: true });
  const restoreSearchPosition = useRef(false);
  const wasSearchOpen = useRef(false);
  const focusedSeq = useRef(0);
  // Replays ask for the composer in an effect: the drawer that triggered them unmounts in the same
  // commit and would otherwise take focus back as it goes away.
  const [focusSeq, setFocusSeq] = useState(0);

  useEffect(() => {
    if (!focusSeq || inert || focusedSeq.current === focusSeq) return;
    // Next frame: the history drawer closes in the same commit as replay and can still own focus.
    const frame = requestAnimationFrame(() => {
      composerRef.current?.focus();
      focusedSeq.current = focusSeq;
    });
    return () => cancelAnimationFrame(frame);
  }, [focusSeq, inert]);

  useEffect(() => {
    if (variant !== "newTab" || inert) return;
    const frame = requestAnimationFrame(() => {
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && focused !== document.body && !focused.closest(".sidebar")) return;
      composerRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [variant, inert]);

  useImperativeHandle(ref, () => ({
    focusComposer() { setFocusSeq((seq) => seq + 1); },
    continueConversation(conversation) {
      resumeRef.current = conversation.sessionFile ?? null;
      const replayed = replayEntries(conversation);
      key.current = replayed.lastKey;
      pendingStarts.current.clear();
      setEntries(replayed.entries);
      const outcome = conversation.turns.at(-1)?.outcome;
      setStatus(outcome ? OUTCOME_LABEL[outcome] : "历史会话 · 未完成");
      setActionError("");
      setUsage(replayed.usage);
      setExpanded(new Set());
      setGroupOverrides(new Map());
      setSearchOpen(false);
      setQuery("");
      atBottomRef.current = true;
      setAtBottom(true);
      setFocusSeq((seq) => seq + 1);
    },
  }));

  useEffect(() => {
    mounted.current = true;
    let cancelled = false;
    let stateReceived = false;
    let modeReceived = false;
    const offState = window.oab.agent.onState((next) => {
      stateReceived = true;
      setState(next);
      if (next !== "running") {
        stopLock.current = false;
        setStopPending(false);
      } else {
        setStatus("");
        // An externally started task closes the mode menu without reopening it when the task ends.
        setModeOpen(false);
        setModeClosing(false);
        if (modeExitTimer.current !== null) window.clearTimeout(modeExitTimer.current);
        modeExitTimer.current = null;
      }
    });
    const offMode = window.oab.agent.onMode((next) => {
      modeReceived = true;
      setModeState(next);
      setModeReady(true);
    });
    void window.oab.agent.state().then(
      (next) => { if (!cancelled && !stateReceived) setState(next); },
      () => { if (!cancelled) setActionError("无法读取 Agent 状态，请重试读取。"); },
    );
    void window.oab.agent.mode().then(
      (next) => {
        if (!cancelled && !modeReceived) {
          setModeState(next);
          setModeReady(true);
        }
      },
      () => { if (!cancelled) setActionError("无法读取权限模式，请重试读取。"); },
    );
    const offEvent = window.oab.agent.onEvent((event: AgentEvent) => {
      if (event.kind === "handoff") setStatus("需要接管");
      if (event.kind === "done" || event.kind === "cancelled" || event.kind === "error") {
        setStatus(event.kind === "done" ? "完成" : event.kind === "cancelled" ? "已停止" : "失败");
        stopLock.current = false;
        setStopPending(false);
        pendingStarts.current.clear();
        streamingKey.current = null;
        setEntries((current) => current.map((entry) => {
          if (entry.running) return { ...entry, running: false, incomplete: true, text: `${entry.text} · 未收到完成结果` };
          return entry.streaming ? { ...entry, streaming: false } : entry;
        }));
      }
      if (event.kind === "text_delta") {
        // First delta opens an agent row; later ones append to it, so the reply grows in place.
        const openKey = streamingKey.current;
        if (openKey === null) {
          const entry: Entry = { key: ++key.current, kind: "agent", text: event.delta, streaming: true };
          streamingKey.current = entry.key;
          setEntries((current) => [...current, entry]);
        } else {
          setEntries((current) => current.map((entry) => entry.key === openKey ? { ...entry, text: entry.text + event.delta } : entry));
        }
        return;
      }
      if (event.kind === "message") {
        // The finished text supersedes what streamed in; without a streamed row it is a plain append.
        const openKey = streamingKey.current;
        streamingKey.current = null;
        if (openKey !== null) {
          setEntries((current) => current.map((entry) => entry.key === openKey ? { ...entry, text: event.text.trim(), streaming: false } : entry));
          return;
        }
      }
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
      cancelled = true;
      mounted.current = false;
      offState();
      offMode();
      offEvent();
    };
  }, [initialRetry]);

  // Live elapsed time for running tool rows.
  useEffect(() => {
    if (!entries.some((entry) => entry.kind === "tool" && entry.running)) return;
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [entries]);

  // Follow the tail only while the reader is at the bottom; scrolling up never yanks the view.
  useEffect(() => {
    if (!atBottomRef.current || searchOpen) return;
    const frame = requestAnimationFrame(() => listRef.current?.scrollTo({ top: listRef.current.scrollHeight }));
    return () => cancelAnimationFrame(frame);
  }, [entries, searchOpen]);

  useEffect(() => {
    const log = listRef.current;
    if (!log) return;
    // A growing draft changes the log viewport without adding any messages.
    const observer = new ResizeObserver(() => {
      if (atBottomRef.current && !searchInputRef.current) log.scrollTop = log.scrollHeight;
    });
    observer.observe(log);
    return () => observer.disconnect();
  }, []);

  const onScroll = () => {
    const element = listRef.current;
    if (!element || searchOpen) return;
    const near = element.scrollHeight - element.scrollTop - element.clientHeight < 48;
    atBottomRef.current = near;
    setAtBottom(near);
  };

  const jumpToBottom = () => {
    const element = listRef.current;
    if (!element) return;
    element.focus({ preventScroll: true });
    element.scrollTo({ top: element.scrollHeight, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
    atBottomRef.current = true;
    setAtBottom(true);
  };

  const closeSearch = () => {
    setQuery("");
    restoreSearchPosition.current = true;
    setSearchOpen(false);
    atBottomRef.current = searchPosition.current.atBottom;
    setAtBottom(searchPosition.current.atBottom);
    searchTriggerRef.current?.focus();
  };

  useEffect(() => {
    const justOpened = searchOpen && !wasSearchOpen.current;
    wasSearchOpen.current = searchOpen;
    if (inert) return;
    if (searchOpen) {
      if (justOpened) searchInputRef.current?.focus();
      return;
    }
    if (restoreSearchPosition.current) {
      restoreSearchPosition.current = false;
      if (listRef.current) listRef.current.scrollTop = searchPosition.current.top;
    }
  }, [searchOpen, inert]);

  const running = state === "running";
  const busy = running || actionPending !== null || state === null || !modeReady;
  const draft = input.trim();
  const showComposerActions = variant === "newTab" && Boolean(draft) && !composerActionsDismissed;
  const tabId = activeTab?.id;
  const suggests = showComposerActions && !inert && !composerComposing && actionPending === null;
  const suggestions = !composerComposing && completions?.tabId === tabId && completions?.draft === draft ? completions.rows : [];
  const statusText = stopPending ? "正在停止 · 等待确认" : actionPending === "submit" ? "正在提交" : actionPending === "reset" ? "正在新建对话" : actionPending === "mode" ? "正在切换模式" : actionPending === "search" ? "正在打开搜索结果" : running ? (status || "任务执行中") : state === null || !modeReady ? (actionError ? "状态读取失败" : "正在读取状态与模式") : status;
  const showStatus = stopPending || actionPending !== null || running || state === null || !modeReady;
  const needle = query.trim().toLowerCase();
  const visible = useMemo(() => (needle ? entries.filter((entry) => entry.text.toLowerCase().includes(needle)) : entries), [entries, needle]);

  useEffect(() => {
    if (!suggests || !tabId) return;
    let current = true;
    const timer = window.setTimeout(() => {
      void window.oab.shell.newTabSearchSuggest(tabId, draft).then((rows) => {
        if (current) setCompletions({ tabId, draft, rows });
      }).catch(() => {
        if (current) setCompletions({ tabId, draft, rows: [] });
      });
    }, SEARCH_SUGGEST_DELAY_MS);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [suggests, tabId, draft]);

  const closeModeMenu = useCallback((restoreFocus = false) => {
    setModeOpen(false);
    if (modeExitTimer.current !== null) window.clearTimeout(modeExitTimer.current);
    modeExitTimer.current = null;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) setModeClosing(false);
    else {
      setModeClosing(true);
      modeExitTimer.current = window.setTimeout(() => {
        modeExitTimer.current = null;
        setModeClosing(false);
      }, MODE_MENU_EXIT_MS);
    }
    if (restoreFocus) modeTriggerRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => () => {
    if (modeExitTimer.current !== null) window.clearTimeout(modeExitTimer.current);
  }, []);

  useEffect(() => {
    if (!modeOpen || busy) return;
    const frame = requestAnimationFrame(() => modeMenuRef.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus());
    const outside = (event: PointerEvent) => {
      if (!modeSwitchRef.current?.contains(event.target as Node)) closeModeMenu();
    };
    document.addEventListener("pointerdown", outside);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("pointerdown", outside);
    };
  }, [modeOpen, busy, closeModeMenu]);

  const modeKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape" && modeOpen) {
      event.preventDefault();
      event.stopPropagation();
      closeModeMenu(true);
      return;
    }
    if (!modeOpen || !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const items = Array.from(modeMenuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]') ?? []);
    if (!items.length) return;
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : event.key === "ArrowDown" ? (current + 1 + items.length) % items.length : (current - 1 + items.length) % items.length;
    items[next]?.focus();
  };

  const switchMode = async (next: AgentMode) => {
    if (next === mode || busy || actionLock.current) return;
    actionLock.current = true;
    setActionPending("mode");
    setActionError("");
    try { await window.oab.agent.setMode(next); }
    catch { if (mounted.current) setActionError("切换模式失败，请重试。当前模式未变更。"); }
    finally {
      actionLock.current = false;
      if (mounted.current) setActionPending(null);
    }
  };

  const chooseMode = (next: AgentMode) => {
    closeModeMenu(true);
    void switchMode(next);
  };

  const newConversation = async (fromNewTab = false) => {
    if (busy || actionLock.current) return;
    actionLock.current = true;
    setActionPending("reset");
    setActionError("");
    try {
      await window.oab.agent.reset();
      if (!mounted.current) return;
      setEntries([]);
      streamingKey.current = null;
      if (fromNewTab || variant === "newTab") setInput((draft) => draft === input ? "" : draft);
      setUsage({ input: 0, output: 0 });
      setExpanded(new Set());
      setGroupOverrides(new Map());
      resumeRef.current = undefined;
      setStatus("");
      setQuery("");
      setSearchOpen(false);
      atBottomRef.current = true;
      setAtBottom(true);
      if (!fromNewTab) setFocusSeq((seq) => seq + 1);
    } catch { if (mounted.current) setActionError("新建对话失败，当前对话已保留，请重试。"); }
    finally {
      actionLock.current = false;
      if (mounted.current) setActionPending(null);
    }
  };

  const onNewTab = useEffectEvent(() => {
    // Consume creation once. A tab opened while busy must not reset the conversation later.
    if (busy || actionLock.current || (!entries.length && !input)) return;
    void newConversation(true);
  });
  useEffect(() => window.oab.tabs.onNewTab(() => onNewTab()), []);

  const stop = async () => {
    if (!running || stopLock.current) return;
    stopLock.current = true;
    setStopPending(true);
    setActionError("");
    try { await window.oab.agent.cancel(); }
    catch {
      stopLock.current = false;
      if (mounted.current) {
        setStopPending(false);
        setActionError("停止请求发送失败，请再次点击停止。任务可能仍在运行。");
      }
    }
    // Resolution is only an IPC acknowledgement. Terminal events/state clear pending.
  };

  const submit = () => {
    const text = input.trim();
    if (!text || busy || actionLock.current) return;
    actionLock.current = true;
    setActionPending("submit");
    setActionError("");
    setStatus("");
    setQuery("");
    setSearchOpen(false);
    const resume = resumeRef.current;
    resumeRef.current = undefined;
    const previousEntries = entries;
    const previousUsage = usage;
    const userEntry: Entry = { key: ++key.current, kind: "user", text };
    setEntries((current) => resume === null ? [userEntry] : [...current, userEntry]);
    if (resume === null) setUsage({ input: 0, output: 0 });
    setInput("");
    task.current = { startedAt: Date.now(), tools: 0, files: 0 };
    atBottomRef.current = true;
    setAtBottom(true);
    // The history drawer covers the panel; it must not hide the running task or its Stop button.
    onPromptSent();
    void window.oab.agent.prompt(text, resume).catch(() => {
      if (!mounted.current) return;
      resumeRef.current = resume;
      setEntries((current) => resume === null ? [...previousEntries, ...current.filter((entry) => entry.key !== userEntry.key)] : current.filter((entry) => entry.key !== userEntry.key));
      if (resume === null) setUsage(previousUsage);
      setInput((draft) => draft ? `${text}\n\n${draft}` : text);
      setActionError("任务提交失败，输入已保留，请重试。");
    }).finally(() => {
      actionLock.current = false;
      if (mounted.current) setActionPending(null);
    });
  };

  const searchBing = (term = draft) => {
    if (variant !== "newTab" || !term || actionPending || actionLock.current) return;
    const url = new URL("https://www.bing.com/search");
    url.searchParams.set("q", term);
    actionLock.current = true;
    setActionPending("search");
    setActionError("");
    void window.oab.tabs.navigate(url.href).then(() => {
      if (mounted.current) setInput((current) => current.trim() === draft ? "" : current);
    }).catch(() => {
      if (mounted.current) setActionError("无法打开搜索结果，输入已保留，请重试。");
    }).finally(() => {
      actionLock.current = false;
      if (mounted.current) setActionPending(null);
    });
  };

  const dismissComposerActions = (event: ReactKeyboardEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    composerRef.current?.focus({ preventScroll: true });
    setComposerActionsDismissed(true);
  };

  const composerKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (composerComposing || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (showComposerActions && event.key === "Escape") {
      dismissComposerActions(event);
      return;
    }
    const { selectionStart, selectionEnd, value } = event.currentTarget;
    if (showComposerActions && event.key === "ArrowDown" && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey &&
        selectionStart === value.length && selectionEnd === value.length && !bingActionRef.current?.disabled) {
      event.preventDefault();
      bingActionRef.current?.focus();
      return;
    }
    if (event.key !== "Enter" || event.shiftKey) return;
    event.preventDefault();
    if (event.repeat) return;
    if (variant === "newTab" && event.getModifierState(SEARCH_MODIFIER)) searchBing();
    else submit();
  };

  const composerActionsKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      dismissComposerActions(event);
      return;
    }
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"));
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = buttons[index + (event.key === "ArrowUp" ? -1 : 1)];
    if (next) next.focus();
    else if (event.key === "ArrowUp") composerRef.current?.focus({ preventScroll: true });
  };

  const toggleExpanded = (entryKey: number) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(entryKey)) next.delete(entryKey);
      else next.add(entryKey);
      return next;
    });
  };

  const page = activeTab?.url && activeTab.url !== "about:blank" ? activeTab : undefined;
  const pageTitle = page?.title || page?.url;
  const newTabEmpty = variant === "newTab" && entries.length === 0;
  const conversationTitle = entries.find((entry) => entry.kind === "user")?.text ?? "新对话";

  const copyAnswer = async (entry: Entry) => {
    try {
      if (!await copyText(entry.text)) throw new Error("Clipboard copy was rejected");
      if (!mounted.current) return;
      setCopiedKey(entry.key);
      window.setTimeout(() => {
        if (mounted.current) setCopiedKey((current) => current === entry.key ? null : current);
      }, 1200);
    } catch {
      if (mounted.current) setActionError("复制回答失败，请允许剪贴板访问后重试。");
    }
  };

  const renderEntry = (entry: Entry) => {
    switch (entry.kind) {
      case "user":
      case "agent":
        return (
          <div key={entry.key} className={`entry ${entry.kind} ${entry.error ? "error" : ""} ${entry.streaming ? "streaming" : ""}`} aria-busy={entry.streaming || undefined}>
            <Markdown text={entry.text} />
            {entry.kind === "agent" && !entry.error ? (
              <div className="message-footer">
                <button className="message-action" title={copiedKey === entry.key ? "已复制" : "复制回答"} aria-label={copiedKey === entry.key ? "已复制" : "复制回答"} onClick={() => void copyAnswer(entry)}>
                  <PanelIcon name={copiedKey === entry.key ? "check" : "copy"} />
                </button>
                <span className="message-model">由 {model || "未配置模型"} AI 生成</span>
              </div>
            ) : null}
          </div>
        );
      case "file":
        return (
          <div key={entry.key} className="entry file">
            <button className="file-card" title={entry.path} aria-label={`在 Finder 中显示 ${entry.text}`} onClick={() => entry.path && void window.oab.agent.reveal(entry.path).catch(() => {
              if (mounted.current) setActionError(`无法在 Finder 中显示 ${entry.text}，请检查文件是否仍存在。`);
            })}>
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
    <div className={`agent-panel ${mode === "local" ? "local" : ""} ${variant === "newTab" ? "new-tab" : ""} ${newTabEmpty ? "empty" : ""} ${variant === "newTab" && historyOpen ? "history-open" : ""}`} inert={inert}>
      <div className="agent-head">
        {variant === "newTab" && !newTabEmpty ? <h1 className="new-tab-title" title={conversationTitle}>{conversationTitle}</h1> : null}
        {variant === "sidebar" && mode === "local" ? <span className="badge-local">本机</span> : null}
        <span className="head-actions">
          {variant === "newTab" ? (
            // Tabbit-shaped: the new-tab surface keeps history in a left column behind one toggle.
            <button className={`nav ${historyOpen ? "on" : ""}`} title={historyOpen ? "收起历史会话" : "展开历史会话"} aria-label={historyOpen ? "收起历史会话" : "展开历史会话"} aria-expanded={historyOpen} aria-pressed={historyOpen} onClick={(event) => onToggleHistory(event.currentTarget)}>
              <PanelIcon name="panelLeft" />
            </button>
          ) : null}
          <button className="nav" title="新对话" aria-label="新对话" onClick={() => void newConversation()} disabled={busy}>
            <PanelIcon name="new" />
          </button>
          {variant === "sidebar" ? <button className="nav" title="历史会话" aria-label="历史会话" onClick={(event) => onToggleHistory(event.currentTarget)} disabled={busy}>
            <PanelIcon name="history" />
          </button> : null}
          {!newTabEmpty ? <button ref={searchTriggerRef} className={`nav ${searchOpen ? "on" : ""}`} title="搜索对话" aria-label="搜索对话" aria-expanded={searchOpen} onClick={() => {
            if (searchOpen) closeSearch();
            else {
              searchPosition.current = { top: listRef.current?.scrollTop ?? 0, atBottom: atBottomRef.current };
              setSearchOpen(true);
            }
          }}>
            <PanelIcon name="search" />
          </button> : null}
          {variant === "sidebar" ? <button className={`nav ${panelWidth >= 520 ? "on" : ""}`} title={panelWidth >= 520 ? "收起宽视图" : "展开为宽视图"} aria-label={panelWidth >= 520 ? "收起宽视图" : "展开为宽视图"} aria-pressed={panelWidth >= 520} onClick={() => onPanelWidthChange(panelWidth >= 520 ? 360 : 560)}>
            <PanelIcon name={panelWidth >= 520 ? "collapse" : "expand"} />
          </button> : null}
        </span>
      </div>
      {searchOpen ? (
        <div className="agent-search" onKeyDown={(event) => {
          if (event.key === "Escape" && !event.nativeEvent.isComposing && event.keyCode !== 229) {
            event.preventDefault();
            event.stopPropagation();
            closeSearch();
          }
        }}>
          <input
            ref={searchInputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索对话内容"
            aria-label="搜索对话内容"
            spellCheck={false}
          />
          <span className="hint" aria-live="polite">
            {needle ? `${visible.length} 条匹配` : ""}
          </span>
        </div>
      ) : null}
      <div className="agent-thread">
        <div className="agent-log" role="region" aria-label="对话内容" tabIndex={0} ref={listRef} onScroll={onScroll}>
          {needle && visible.length === 0 ? (
            <div className="agent-no-match">
              <p>没有匹配的对话内容</p>
              <button className="chip" onClick={() => { setQuery(""); searchInputRef.current?.focus(); }}>清除搜索</button>
            </div>
          ) : null}
          {entries.length === 0 && !needle && variant === "sidebar" ? (
            <div className="agent-empty">
              <p>{mode === "local" ? "描述一个任务，Agent 可以操作浏览器、文件和命令。" : "问点什么，或让它打开链接查一查。"}</p>
              <div className="agent-chips">
                <button className="chip" onClick={() => { setInput("总结当前页面，并列出关键结论。"); composerRef.current?.focus(); }}>
                  <PanelIcon name="page" />
                  总结当前页
                </button>
                <button className="chip" onClick={() => { setInput("解释我在页面上选中的内容。"); composerRef.current?.focus(); }}>
                  <PanelIcon name="chat" />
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
                  <span className="tool-group-title">执行步骤{groupRunning ? " · 执行中" : block.entries.some((entry) => entry.error) ? " · 有失败" : block.entries.some((entry) => entry.incomplete) ? " · 结果未确认" : ""}</span>
                  <span className="tool-group-meta">{block.entries.length} 步{meta ? ` · ${meta}` : ""}</span>
                  <span className="caret" aria-hidden><PanelIcon name="down" /></span>
                </button>
                <div className="tool-group-body">
                  {block.entries.map((entry) => (
                    <div key={entry.key} className={`entry tool ${entry.error ? "error" : ""} ${entry.running ? "running" : ""} ${expanded.has(entry.key) ? "expanded" : ""}`}>
                      <button className="tool-block" onClick={() => toggleExpanded(entry.key)} aria-expanded={expanded.has(entry.key)} title="展开/收起参数与结果">
                        <span className={`dot ${entry.running ? "spin" : entry.error ? "fail" : entry.incomplete ? "unknown" : "done"}`} aria-hidden />
                        <span className="tool-text">{entry.running ? `${entry.text} · 执行中 · ${((now - (entry.startedAt ?? now)) / 1000).toFixed(1)}s` : entry.text}</span>
                        <span className="tool-chip">{entry.tool}</span>
                        <span className="caret" aria-hidden><PanelIcon name="down" /></span>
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
        {!searchOpen && !atBottom && entries.length > 0 ? (
          <button className="jump-bottom" aria-label="回到底部" onClick={jumpToBottom}>
            <PanelIcon name="down" />
          </button>
        ) : null}
      </div>
      <div className="agent-composer">
        {newTabEmpty ? <div className="new-tab-mark" aria-hidden="true">
          <img src={productLogo} alt="" width="72" height="72" />
        </div> : null}
        {showStatus ? <div className="agent-status-row"><span className="agent-status" role="status" aria-atomic="true">{statusText}</span></div> : null}
        {actionError ? <p className="agent-action-error" role="alert">{actionError}</p> : null}
        {actionError && (state === null || !modeReady) ? (
          <button className="chip" onClick={() => { setActionError(""); setInitialRetry((seq) => seq + 1); }}>重试读取状态</button>
        ) : null}
        {page && pageTitle ? (
          <div className="agent-page" title={page.title && page.title !== page.url ? `${pageTitle}\n${page.url}` : page.url}>
            <PanelIcon name="page" />
            <span className="agent-page-label">当前页</span>
            <span className="agent-page-title">{pageTitle}</span>
            {page.url !== pageTitle ? <span className="agent-page-url">{page.url}</span> : null}
            <span className="agent-page-link"><PanelIcon name="link" /></span>
          </div>
        ) : null}
        <div className="agent-input">
          <textarea
            ref={composerRef}
            rows={2}
            value={input}
            onChange={(event) => {
              const next = event.target.value;
              if (next.trim() !== draft) setCompletions(null);
              setInput(next);
              setComposerActionsDismissed(false);
            }}
            onCompositionStart={() => {
              setComposerComposing(true);
              setCompletions(null);
            }}
            onCompositionEnd={() => setComposerComposing(false)}
            onBlur={() => setComposerComposing(false)}
            onFocus={() => setComposerActionsDismissed(false)}
            onKeyDown={composerKeyDown}
            placeholder={running ? "执行中…可先写下来" : variant === "newTab" ? (newTabEmpty ? (mode === "local" ? "描述要处理的网页或本机任务" : "与选中的模型对话") : "继续提问") : "输入任务，或问问当前页面"}
            aria-label="输入任务"
            aria-keyshortcuts={variant === "newTab" ? `Enter ${SEARCH_MODIFIER}+Enter` : "Enter"}
            spellCheck={false}
          />
          <div className="agent-bar">
            <div className={`mode-switch ${modeOpen && !busy ? "open" : ""}`} ref={modeSwitchRef} onKeyDown={modeKeyDown}>
              <button
                ref={modeTriggerRef}
                type="button"
                className="mode-trigger"
                aria-label="权限模式"
                aria-haspopup="menu"
                aria-expanded={modeOpen && !busy}
                data-mode={mode}
                disabled={busy}
                title={running ? "任务运行中不能切换模式" : "模式在下发任务时生效"}
                onClick={() => {
                  if (modeOpen) closeModeMenu();
                  else {
                    if (modeExitTimer.current !== null) window.clearTimeout(modeExitTimer.current);
                    modeExitTimer.current = null;
                    setModeClosing(false);
                    setModeOpen(true);
                  }
                }}
              >
                <PanelIcon name={mode} />
                <span>{MODE_LABEL[mode]}</span>
                <PanelIcon name="down" />
              </button>
              {(modeOpen && !busy) || modeClosing ? (
                <div
                  className={`mode-menu ${modeOpen && !busy ? "" : "closing"}`}
                  role="menu"
                  aria-label="选择权限模式"
                  aria-hidden={!modeOpen || busy || undefined}
                  inert={!modeOpen || busy}
                  ref={modeMenuRef}
                >
                  {(["chat", "local"] as const).map((value) => (
                    <button type="button" role="menuitemradio" aria-checked={mode === value} className="mode-option" key={value} onClick={() => chooseMode(value)}>
                      <PanelIcon name={value} />
                      <span className="mode-option-copy">
                        <strong>{MODE_LABEL[value]}</strong>
                        <small>{value === "chat" ? "问答搜索，快速浏览或跳转网页" : "本机执行，处理文件、代码并操作浏览器"}</small>
                      </span>
                      {mode === value ? <span className="mode-check"><PanelIcon name="check" /></span> : null}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
            <div className="agent-foot">
              <span className="agent-model" title={model ? `${model}（设置页可改）` : "未配置模型"}>
                {model || "未配置模型"}
              </span>
              {usage.input + usage.output > 0 ? (
                <span className="agent-tokens" title="本对话累计 token">
                  {formatTokens(usage.input)} in / {formatTokens(usage.output)} out
                </span>
              ) : null}
            </div>
            {running ? (
              <button className="stop" title={stopPending ? "等待 Agent 确认停止" : "停止当前任务"} aria-label={stopPending ? "正在停止，等待确认" : "停止当前任务"} aria-disabled={stopPending} onClick={() => void stop()}>
                <PanelIcon name="stop" />
              </button>
            ) : (
              <button className="send" title="发送（Enter）" aria-label="发送" onClick={submit} disabled={!draft || busy}>
                <PanelIcon name="send" />
              </button>
            )}
          </div>
          {showComposerActions ? (
            <div className="composer-actions" role="group" aria-label="输入操作" onKeyDown={composerActionsKeyDown}>
              <button type="button" className="composer-action" disabled={busy} onClick={() => {
                composerRef.current?.focus({ preventScroll: true });
                submit();
              }}>
                <PanelIcon name="chat" />
                <span className="composer-action-query">{draft}</span>
                <span className="composer-action-label">发送对话</span>
                <kbd aria-hidden="true">↵</kbd>
              </button>
              <button type="button" className="composer-action" ref={bingActionRef} disabled={actionPending !== null} onClick={() => {
                composerRef.current?.focus({ preventScroll: true });
                searchBing();
              }}>
                <PanelIcon name="search" />
                <span className="composer-action-query">{draft}</span>
                <span className="composer-action-label">Microsoft Bing 搜索</span>
                <kbd aria-hidden="true">{SEARCH_MODIFIER === "Meta" ? "⌘ + ↵" : "Ctrl + ↵"}</kbd>
              </button>
              {suggestions.map((term) => (
                <button key={term} type="button" className="composer-action composer-suggestion" disabled={actionPending !== null} onClick={() => {
                  composerRef.current?.focus({ preventScroll: true });
                  searchBing(term);
                }}>
                  <PanelIcon name="search" />
                  <span className="composer-action-query">{term}</span>
                  <span className="composer-action-label">Microsoft Bing 搜索</span>
                </button>
              ))}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
});
