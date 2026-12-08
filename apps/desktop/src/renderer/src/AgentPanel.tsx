import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { LAYOUT, type AgentMode, type AgentState, type ConversationDetail, type ModelSelectionUpdate, type PromptImage, type PromptReference, type TabSummary } from "../../shared/ipc";
import { copyText, Markdown } from "./Markdown";
import { Composer, segmentsHtml, segmentsMarkup, type ComposerHandle, type ComposerImage, type ComposerKeyContext, type ComposerValue } from "./Composer";
import { conversations } from "./conversations";
import { browserIssueDetail, browserIssueLine, browserPhaseLabel, formatClock, formatDuration, formatTokens, IMAGE_ONLY_TEXT, MODE_LABEL, OUTCOME_LABEL, recentOutput, runLabel, runsOf, STAGE_LABEL, stageStatusLabel, stepKind, toolCommand, toolStatusLabel, type Entry, type StepKind } from "./agent-entries";
import { modelAcceptsImages, resolveModelName, useModelCatalog } from "./ModelCatalogClient";
import { ModelSwitcher, type ModelSelectionView } from "./ModelSwitcher";
import { PanelIcon, type PanelIconName } from "./PanelIcon";
import { ProjectPicker } from "./ProjectPicker";
import { UserImages } from "./UserImages";
import productLogo from "./assets/product-logo.png";

const SEARCH_MODIFIER = navigator.platform.startsWith("Mac") ? "Meta" : "Control";
const SEARCH_SUGGEST_DELAY_MS = 250;
const MODE_MENU_EXIT_MS = 120;

type Block = { kind: "single"; entry: Entry } | { kind: "tools"; key: number; entries: Entry[] };

/** Consecutive step rows collapse into one 执行步骤 block, so long tasks read as a few summaries
 * instead of a wall of rows (Tabbit's aggregation; finished groups close themselves). Tool calls and
 * browser receipts are both steps of the same task: a receipt never gets a card of its own. */
function groupEntries(entries: Entry[]): Block[] {
  const blocks: Block[] = [];
  let tools: Entry[] = [];
  const flush = () => {
    if (tools.length) blocks.push({ kind: "tools", key: tools[0]!.key, entries: tools });
    tools = [];
  };
  for (const entry of entries) {
    if (entry.kind === "tool" || entry.kind === "browser") tools.push(entry);
    else {
      flush();
      blocks.push({ kind: "single", entry });
    }
  }
  flush();
  return blocks;
}

/** A step whose outcome is not confirmed: a tool row flagged incomplete, or an uncertain receipt. */
function stepUncertain(entry: Entry): boolean {
  return Boolean(entry.incomplete) || entry.receiptStatus === "uncertain";
}

/** 11px file badge: the extension (or a generic glyph) instead of an emoji icon. */
function fileBadge(name: string): string {
  const ext = /\.([a-z0-9]{1,5})$/i.exec(name)?.[1];
  return ext ? ext.toUpperCase().slice(0, 4) : "文件";
}

/** The page a selection came from, as the quote chip's origin label. */
function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

/** The glyph a node's toggle leads with, by what the call does; anything unknown reads as a page. */
const TOOL_ICON: Record<string, PanelIconName> = {
  bash: "terminal",
  read: "file",
  write: "file",
  edit: "file",
  browser_js: "globe",
  list_tabs: "globe",
  page_goto: "globe",
  page_click: "globe",
  page_click_link: "globe",
  page_fill: "globe",
  page_type: "globe",
  page_press: "globe",
  page_select_option: "globe",
  page_hover: "globe",
  page_scroll: "globe",
  page_scroll_into_view: "globe",
  page_keyboard_type: "globe",
  page_key_press: "globe",
  page_inner_text: "globe",
  page_read: "globe",
  page_markdown: "globe",
  page_wait_for: "globe",
  page_screenshot: "globe",
  page_evaluate: "globe",
  web_search: "search",
};

/** The glyph a stage row leads with, by what its steps did. */
const STAGE_ICON: Record<StepKind, PanelIconName> = {
  browse: "globe",
  command: "terminal",
  read: "file",
  write: "file",
  search: "search",
  other: "page",
};

export interface AgentPanelHandle {
  /** Enter a stored conversation and resume its session on the next prompt. */
  continueConversation(conversation: ConversationDetail): void;
  /** Shows a conversation that is still in memory (e.g. running in the background). */
  showConversation(id: string): void;
  /** Drops the deleted session file's conversation from view and starts a fresh draft. */
  dropSession(sessionFile: string): void;
  /** Focus after the parent has dismissed any overlay. */
  focusComposer(): void;
  /** Starts a fresh draft; the session surface keeps this action inside its sidebar. */
  newConversation(): void;
  /** Opens the in-conversation search; the session surface keeps this action inside its sidebar. */
  openSearch(): void;
}

// The sidebar follows the conversation tail only while the reader is at the bottom.
export const AgentPanel = forwardRef<
  AgentPanelHandle,
  { activeTab?: TabSummary; modelView: ModelSelectionView | null; onModelSave: (patch: ModelSelectionUpdate) => Promise<void>; onOpenSettings: () => void; panelWidth: number; panelMaxWidth: number; variant?: "sidebar" | "newTab"; onPanelWidthChange: (width: number) => void; historyOpen: boolean; onToggleHistory: (trigger: HTMLButtonElement) => void; onPromptSent: () => void; inert?: boolean }
>(function AgentPanel({ activeTab, modelView, onModelSave, onOpenSettings, panelWidth, panelMaxWidth, variant = "sidebar", onPanelWidthChange, historyOpen, onToggleHistory, onPromptSent, inert = false }, ref) {
  // Entries and usage come from the conversation on screen; other conversations keep recording
  // in the store while the panel shows this one (ADR 0013).
  const active = useSyncExternalStore(conversations.subscribe, conversations.active);
  const activeId = useSyncExternalStore(conversations.subscribe, conversations.activeId);
  const entries = active.entries;
  const runningList = useSyncExternalStore(conversations.subscribe, conversations.running);
  const background = useMemo(() => runningList.filter((item) => !item.active), [runningList]);
  const [state, setState] = useState<AgentState | null>(null);
  const [actionPending, setActionPending] = useState<"submit" | "reset" | "mode" | "search" | null>(null);
  const [stopPending, setStopPending] = useState(false);
  const [status, setStatus] = useState("");
  const [actionError, setActionError] = useState("");
  const [initialRetry, setInitialRetry] = useState(0);
  const actionLock = useRef(false);
  const stopLock = useRef(false);
  const forkLock = useRef(false);
  const mounted = useRef(false);
  const [mode, setModeState] = useState<AgentMode>("chat");
  const [modeReady, setModeReady] = useState(false);
  const [projectPending, setProjectPending] = useState(false);
  const [input, setInput] = useState("");
  // The draft lives in the composer; `input` and `attachments` mirror what it reports.
  const [attachments, setAttachments] = useState<ComposerImage[]>([]);
  /** The tabs offered for `@`; null while the picker is closed. */
  const [tabPicker, setTabPicker] = useState<TabSummary[] | null>(null);
  const [composerActionsDismissed, setComposerActionsDismissed] = useState(false);
  const [composerComposing, setComposerComposing] = useState(false);
  const [completions, setCompletions] = useState<{ tabId: string; draft: string; rows: string[] } | null>(null);
  const usage = active.usage;
  const catalog = useModelCatalog();
  // Footer placeholder before a task announces its actual model: the current default selection.
  const defaultModelName = modelView ? resolveModelName(catalog.providers, modelView.customProviders, modelView.selectedModel) : "";
  /** Per-node disclosure overrides; a node without one follows its own state: open while it runs,
   * closed once it has finished, so a finished task collapses back to a scannable list. */
  const [nodeOverrides, setNodeOverrides] = useState<ReadonlyMap<number, boolean>>(new Map());
  /** Nodes showing a return in full instead of its recent tail; empty means every node shows the tail. */
  const [fullOutputs, setFullOutputs] = useState<ReadonlySet<number>>(new Set());
  /** Per-stage and per-run disclosure overrides; without one, each follows its own steps. */
  const [stageOverrides, setStageOverrides] = useState<ReadonlyMap<number, boolean>>(new Map());
  const [runOverrides, setRunOverrides] = useState<ReadonlyMap<number, boolean>>(new Map());
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const [groupOverrides, setGroupOverrides] = useState<ReadonlyMap<number, boolean>>(new Map());
  const [atBottom, setAtBottom] = useState(true);
  const [modeOpen, setModeOpen] = useState(false);
  const [regenMenuKey, setRegenMenuKey] = useState<number | null>(null);
  const [modeClosing, setModeClosing] = useState(false);
  const [copiedKey, setCopiedKey] = useState<number | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const atBottomRef = useRef(true);
  const composerRef = useRef<ComposerHandle>(null);
  // Programmatic text changes go to the editor, which reports the draft back through its onChange.
  const inputRef = useRef("");
  const setDraftText = (text: string) => {
    inputRef.current = text;
    setInput(text);
    composerRef.current?.setText(text);
  };
  const clearDraft = () => {
    inputRef.current = "";
    setInput("");
    setAttachments([]);
    composerRef.current?.clear();
  };
  const bingActionRef = useRef<HTMLButtonElement>(null);
  const searchTriggerRef = useRef<HTMLButtonElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const modeSwitchRef = useRef<HTMLDivElement>(null);
  const tabPickerRef = useRef<HTMLDivElement>(null);
  const modeTriggerRef = useRef<HTMLButtonElement>(null);
  const modeMenuRef = useRef<HTMLDivElement>(null);
  const modeExitTimer = useRef<number | null>(null);
  const searchPosition = useRef({ top: 0, atBottom: true });
  const restoreSearchPosition = useRef(false);
  const wasSearchOpen = useRef(false);
  const focusedSeq = useRef(0);
  // The selection listener registers once; `inert` and the active tab are read through refs so
  // re-subscribing on every tab change (and its brief unsubscribe window) is unnecessary.
  const inertRef = useRef(inert);
  inertRef.current = inert;
  const activeTabIdRef = useRef<string | undefined>(activeTab?.id);
  activeTabIdRef.current = activeTab?.id;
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

  /** Conversation-independent view state is reset whenever another conversation comes on screen. */
  const resetViewState = (status: string) => {
    setStatus(status);
    setActionError("");
    setStopPending(false);
    stopLock.current = false;
    setNodeOverrides(new Map());
    setFullOutputs(new Set());
    setStageOverrides(new Map());
    setRunOverrides(new Map());
    setGroupOverrides(new Map());
    setCopiedKey(null);
    setSearchOpen(false);
    setQuery("");
    setCompletions(null);
    atBottomRef.current = true;
    setAtBottom(true);
  };

  // Switching tabs puts a different conversation on screen (ADR 0014); it starts with clean view
  // state, like the imperative switches below. Focus is not touched: the user just picked a tab.
  const shownId = useRef(activeId);
  useEffect(() => {
    if (shownId.current === activeId) return;
    shownId.current = activeId;
    resetViewState("");
  }, [activeId]);

  useImperativeHandle(ref, () => ({
    focusComposer() { setFocusSeq((seq) => seq + 1); },
    continueConversation(conversation) {
      conversations.loadFromHistory(conversation);
      // Claim the id here so the activeId effect below does not clear the status text just set.
      shownId.current = conversations.activeId();
      const outcome = conversation.turns.at(-1)?.outcome;
      resetViewState(outcome ? OUTCOME_LABEL[outcome] : "历史会话 · 未完成");
      setFocusSeq((seq) => seq + 1);
    },
    /** Shows a conversation that is still in memory, typically one running in the background. */
    showConversation(id) {
      const snapshot = conversations.get(id);
      if (!snapshot) return;
      conversations.activate(id);
      // Claim the id here so the activeId effect below does not clear the status text just set.
      shownId.current = id;
      resetViewState(snapshot.running ? "任务执行中" : snapshot.outcome ? OUTCOME_LABEL[snapshot.outcome] : "");
      setFocusSeq((seq) => seq + 1);
    },
    /** The conversation on screen (or in a tab) was deleted from history: fall back to a fresh draft. */
    dropSession(sessionFile) {
      conversations.dropSession(sessionFile);
      shownId.current = conversations.activeId();
      resetViewState("会话已删除");
    },
    newConversation() { newConversation(); },
    openSearch() { openSearch(); },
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
    // Entries are recorded by the conversation store for every conversation; the panel only reacts
    // to the conversation on screen (ADR 0013).
    const offEvent = window.oab.agent.onEvent((taskId, event) => {
      if (event.kind === "handoff" && conversations.owns(taskId)) setStatus("需要接管");
      // The queued message just fired ("queued") or was dropped with a cancelled task
      // ("queued-dropped"): either way the "已排队" note is over, and the next task starts
      // without the previous task's browser phase.
      if (event.kind === "queued" || event.kind === "queued-dropped") {
        setStatus("");
      }
      if (event.kind === "queued-dropped" && conversations.owns(taskId)) setActionError("任务已停止，排队中的消息未发送。");
    });
    // Selection on the active tab's page mirrors into the composer's one live quote chip (F1): a
    // new selection replaces it, a cleared selection removes it, nothing is ever sent by itself.
    const offSelection = window.oab.tabs.onSelection((tabId, text, url) => {
      if (inertRef.current || tabId !== activeTabIdRef.current) return;
      composerRef.current?.updateLiveQuote(hostOf(url) || url, text || null, url, tabId);
    });
    return () => {
      cancelled = true;
      mounted.current = false;
      offState();
      offMode();
      offEvent();
      offSelection();
    };
  }, [initialRetry]);

  // A conversation that stopped (finished, cancelled or failed) while buffered events were replayed
  // still has to release Stop and show its outcome.
  const wasRunning = useRef(active.running);
  useEffect(() => {
    if (wasRunning.current && !active.running) {
      stopLock.current = false;
      setStopPending(false);
      setStatus(active.outcome ? OUTCOME_LABEL[active.outcome] : "");
    }
    wasRunning.current = active.running;
  }, [active.running, active.outcome]);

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
    // The session surface keeps its search trigger in the sidebar, so focus returns to the composer.
    if (searchTriggerRef.current) searchTriggerRef.current.focus();
    else composerRef.current?.focus({ preventScroll: true });
  };

  const openSearch = () => {
    searchPosition.current = { top: listRef.current?.scrollTop ?? 0, atBottom: atBottomRef.current };
    setSearchOpen(true);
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

  // "Running" is per conversation: another one may keep working in the background.
  const running = active.running;
  const stickyMode = active.mode;
  const busy = actionPending !== null || state === null || !modeReady || !active.projectReady || projectPending;
  /** The mode switch stops being free once the conversation on screen has a sticky mode (F5): the
   * running task, and the prompts queued behind it, run in that mode until the conversation ends. */
  const modeLocked = stickyMode !== null && stickyMode !== mode;
  const draft = input.trim();
  const showComposerActions = variant === "newTab" && Boolean(draft) && !composerActionsDismissed;
  const tabId = activeTab?.id;
  const suggests = showComposerActions && !inert && !composerComposing && actionPending === null;
  const suggestions = !composerComposing && completions?.tabId === tabId && completions?.draft === draft ? completions.rows : [];
  const browserPhase = browserPhaseLabel(active.browserReceipts.values());
  const statusText = stopPending ? "正在停止 · 等待确认" : actionPending === "submit" ? "正在提交" : actionPending === "reset" ? "正在新建对话" : actionPending === "mode" ? "正在切换模式" : actionPending === "search" ? "正在打开搜索结果" : projectPending ? "正在切换项目" : !active.projectReady ? "正在读取项目" : running ? (status || browserPhase || "任务执行中") : state === null || !modeReady ? (actionError ? "状态读取失败" : "正在读取状态与模式") : status;
  const showStatus = stopPending || actionPending !== null || running || state === null || !modeReady || !active.projectReady || projectPending;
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
    // A regeneration menu belongs to the conversation on screen: another one coming on screen
    // closes it, like every other view-local state in resetViewState.
    setRegenMenuKey(null);
  }, [activeId]);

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

  // A new conversation only switches the panel to an empty one; whatever is running keeps going
  // in the background and stays reachable from the history list (ADR 0013).
  const newConversation = () => {
    if (!active.running && !active.entries.length && !input && !attachments.length && !active.sessionFile) return;
    conversations.startDraft();
    resetViewState("");
    if (variant === "newTab") clearDraft();
    setFocusSeq((seq) => seq + 1);
  };

  const stop = async () => {
    if (!running || stopLock.current) return;
    const taskId = active.taskId;
    if (!taskId) return;
    stopLock.current = true;
    setStopPending(true);
    setActionError("");
    try { await window.oab.agent.cancel(taskId); }
    catch {
      stopLock.current = false;
      if (mounted.current) {
        setStopPending(false);
        setActionError("停止请求发送失败，请再次点击停止。任务可能仍在运行。");
      }
    }
    // Resolution is only an IPC acknowledgement. Terminal events/state clear pending.
  };

  const composerChange = (value: ComposerValue) => {
    inputRef.current = value.text;
    if (value.text.trim() !== draft) setCompletions(null);
    setInput(value.text);
    setAttachments(value.images);
    setComposerActionsDismissed(false);
  };

  /** Enter without Shift sends; the composer keeps the browser from inserting a line break for it. */
  const composerEnter = (event: KeyboardEvent) => {
    if (event.repeat) return;
    if (variant === "newTab" && event.getModifierState(SEARCH_MODIFIER)) searchBing();
    else submit();
  };

  /** Sends a prompt, queueing it behind the conversation's running task (F5). The user bubble is
   * recorded now, and the renderer keeps showing "任务执行中" until the queued prompt fires. */
  const submit = () => {
    // Images alone are a valid prompt; the placeholder keeps the task record and the model in sync.
    const typed = input.trim();
    const text = typed || (attachments.length ? IMAGE_ONLY_TEXT : "");
    if (!text || busy || actionLock.current) return;
    if (conversations.sessionRunningElsewhere(active.sessionFile)) {
      setActionError("该会话正在另一个标签中执行任务，请等待完成或先停止后再发送。输入已保留。");
      return;
    }
    if (attachments.length && modelView && modelAcceptsImages(catalog.providers, modelView.customProviders, modelView.selectedModel) === false) {
      setActionError("当前模型不支持图片输入，请切换到支持图片的模型，或移除图片后再发送。输入已保留。");
      return;
    }
    actionLock.current = true;
    setActionPending("submit");
    setActionError("");
    setStatus("");
    setQuery("");
    setSearchOpen(false);
    // A conversation with a file continues it (with the history note only on its first prompt after
    // being loaded from the task list); anything else starts a new conversation.
    const { sessionFile, continued, project } = active;
    // The conversation's sticky mode (F5): a running task's mode carries to follow-up prompts; a
    // fresh conversation starts with the switch's current position.
    const promptMode = active.mode ?? mode;
    const sent = attachments;
    const snapshot = composerRef.current?.snapshot() ?? [];
    const markup = segmentsMarkup(snapshot);
    // Chips become references the agent reads before the prompt runs: a tab chip names a page, a
    // selection quote names its text and the page it came from.
    const references: PromptReference[] = snapshot.flatMap((segment): PromptReference[] => {
      if (segment.type === "reference") return [{ type: "webpage", tabId: segment.reference.tabId, title: segment.reference.title, url: segment.reference.url }];
      if (segment.type === "quote" && segment.quote.tabId && segment.quote.url) return [{ type: "selection", tabId: segment.quote.tabId, title: segment.quote.origin, url: segment.quote.url, text: segment.quote.text }];
      return [];
    });
    const htmlContent = references.length ? segmentsHtml(snapshot) : undefined;
    const images: PromptImage[] = sent.map((image) => ({ name: image.name, mimeType: image.mimeType, data: image.dataUrl.slice(image.dataUrl.indexOf(",") + 1) }));
    const conversationId = conversations.beginPrompt(text, sent.map((image) => ({ src: image.dataUrl, name: image.name })), markup, promptMode);
    // The draft goes back as it was — chips in their places — if the prompt is refused.
    inputRef.current = "";
    setInput("");
    setAttachments([]);
    composerRef.current?.clear();
    atBottomRef.current = true;
    setAtBottom(true);
    // The history drawer covers the panel; it must not hide the running task or its Stop button.
    onPromptSent();
    void window.oab.agent.prompt(text, {
      ...(sessionFile ? { conversation: sessionFile, ...(continued ? { continued: true } : {}) } : {}),
      projectId: project?.id ?? null,
      mode: promptMode,
      ...(images.length ? { images, markup } : {}),
      ...(references.length ? { references, ...(htmlContent ? { htmlContent } : {}) } : {}),
    })
      .then((taskId) => { if (taskId === "queued") setStatus("已排队：将在当前任务结束后自动发送"); else conversations.attach(conversationId, taskId); })
      .catch((error) => {
        conversations.failPrompt(conversationId);
        if (!mounted.current || conversations.activeId() !== conversationId) return;
        // Only typed text goes back into the composer (the image-only placeholder is not something the
        // user wrote); pasted images return with it when the composer holds none. One write puts both
        // back, so neither step can erase the other.
        const current = composerRef.current?.getValue() ?? { text: "", images: [] };
        // Whatever the user typed or pasted meanwhile stays as it is (its chips in place); the sent
        // text goes in front of it and the sent chips only come back when the composer holds no image.
        const kept = current.text || current.images.length ? composerRef.current!.snapshot() : [];
        const sentChips = current.images.length ? [] : snapshot.filter((segment) => segment.type === "image");
        if (composerRef.current && (typed || sentChips.length)) {
          composerRef.current.restore([{ type: "text", text: typed ? (current.text ? `${typed}\n\n` : typed) : "" }, ...sentChips, ...kept]);
          const text = typed ? (current.text ? `${typed}\n\n${current.text}` : typed) : current.text;
          inputRef.current = text;
          setInput(text);
        }
        const projectFailed = project && error instanceof Error && error.message.includes("项目");
        setActionError(projectFailed ? "项目目录不可用，输入已保留。请重新选择项目或不关联项目后再发送。" : "任务提交失败，输入已保留，请重试。");
      })
      .finally(() => {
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
      if (mounted.current && inputRef.current.trim() === draft) setDraftText("");
    }).catch(() => {
      if (mounted.current) setActionError("无法打开搜索结果，输入已保留，请重试。");
    }).finally(() => {
      actionLock.current = false;
      if (mounted.current) setActionPending(null);
    });
  };

  const dismissComposerActions = (event: { preventDefault(): void; stopPropagation(): void }) => {
    event.preventDefault();
    event.stopPropagation();
    composerRef.current?.focus({ preventScroll: true });
    setComposerActionsDismissed(true);
  };

  /** Runs before the editor acts on a key; true keeps the key from it. Enter is handled by `composerEnter`. */
  const composerKeyDown = (event: KeyboardEvent, { isAtEnd }: ComposerKeyContext): boolean => {
    if (composerComposing || event.isComposing || event.keyCode === 229) return false;
    if (showComposerActions && event.key === "Escape") {
      dismissComposerActions(event);
      return true;
    }
    // `@` opens the tab picker instead of typing the character (Shift is part of the key on most layouts,
    // so it must not be excluded); Escape closes it without inserting one.
    if (tabPicker && event.key === "Escape") {
      setTabPicker(null);
      return true;
    }
    if (tabPicker && event.key === "ArrowDown") {
      event.preventDefault();
      tabPickerRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
      return true;
    }
    if (event.key === "@" && !event.ctrlKey && !event.metaKey && !event.altKey && !showComposerActions) {
      event.preventDefault();
      openTabPicker();
      return true;
    }
    if (showComposerActions && event.key === "ArrowDown" && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey &&
        isAtEnd && !bingActionRef.current?.disabled) {
      event.preventDefault();
      bingActionRef.current?.focus();
      return true;
    }
    return false;
  };

  /** Offers the open tabs to reference; the toolbar's `@` and the `@` key both land here. */
  const openTabPicker = () => {
    void window.oab.tabs.list()
      .then((tabs) => setTabPicker(tabs.filter((tab) => /^https?:/.test(tab.url))))
      .catch(() => setTabPicker([]));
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

  /** `@` picker: Escape or choosing a tab closes it; Up/Down move between the offered tabs. */
  const tabPickerKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      setTabPicker(null);
      composerRef.current?.focus({ preventScroll: true });
      return;
    }
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"));
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = buttons[index + (event.key === "ArrowDown" ? 1 : -1)];
    if (next) next.focus();
    else composerRef.current?.focus({ preventScroll: true });
  };

  /** Puts one tab reference chip into the draft for each picked tab. */
  const pickTabs = (tabs: TabSummary[]) => {
    const base = Date.now();
    tabs.forEach((tab, index) => composerRef.current?.insertReference({ id: base + index, tabId: tab.id, title: tab.title || tab.url, url: tab.url }));
    setTabPicker(null);
    composerRef.current?.focus({ preventScroll: true });
  };

  const toggleNode = (entryKey: number, open: boolean) => {
    setNodeOverrides((current) => {
      const next = new Map(current);
      next.set(entryKey, !open);
      return next;
    });
  };

  const toggleFullOutput = (entryKey: number) => {
    setFullOutputs((current) => {
      const next = new Set(current);
      if (next.has(entryKey)) next.delete(entryKey);
      else next.add(entryKey);
      return next;
    });
  };

  /** Every level of the step tree flips the same way: remember the reader's choice for that row. */
  const flip = (setter: (updater: (current: ReadonlyMap<number, boolean>) => ReadonlyMap<number, boolean>) => void, key: number, open: boolean) => {
    setter((current) => new Map(current).set(key, !open));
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

  /** True while the conversation on screen can be forked from a message: file-backed, and no task
   * in flight whose turns are not all flushed to disk yet. */
  const forkable = Boolean(active.sessionFile) && !active.running;

  /** Keys of each turn's last reply message. A fork keeps whole turns, so the only fork points are
   * right after a turn's final reply; earlier messages of a multi-message turn cannot anchor one.
   * Error replies never anchor: their footer (the button's home) is not rendered.
   * `latest` is the last reply of the newest turn, or null while that turn has no reply yet: the
   * model line waits there until the turn is no longer running. */
  const turnReplies = useMemo(() => {
    const keys = new Set<number>();
    let lastReply: Entry | null = null;
    for (const entry of entries) {
      if (entry.kind === "agent" && !entry.error) lastReply = entry;
      else if (entry.kind === "user") {
        if (lastReply) keys.add(lastReply.key);
        lastReply = null;
      }
    }
    if (lastReply) keys.add(lastReply.key);
    return { keys, latest: lastReply?.key ?? null };
  }, [entries]);
  const forkableReplyKeys = turnReplies.keys;

  /** True for a reply that closes its turn and whose turn is no longer running: the one place in the
   * turn that carries the copy, fork and regenerate actions and the model line. A task interleaves
   * text with tool calls as separate messages, and a footer under each of them read as repeated
   * captions. */
  const turnClosed = (entry: Entry) => forkableReplyKeys.has(entry.key) && !(active.running && entry.key === turnReplies.latest);

  /** Forks the conversation after the turn this reply closes; the fork opens as a new conversation. */
  const forkFromReply = (reply: Entry) => {
    if (!forkable || forkLock.current) return;
    const sessionFile = active.sessionFile!;
    const index = entries.findIndex((candidate) => candidate.key === reply.key);
    if (index < 0) return;
    // The reply closes the turn whose user message precedes it.
    const turnIndex = entries.slice(0, index + 1).filter((candidate) => candidate.kind === "user").length;
    if (turnIndex < 1) return;
    forkLock.current = true;
    setActionError("");
    void window.oab.history.fork(sessionFile, turnIndex).then(
      (forked) => {
        forkLock.current = false;
        if (!mounted.current) return;
        if (!forked) {
          setActionError("分叉失败：找不到该会话的记录，请刷新历史列表后重试。");
          return;
        }
        conversations.loadFromHistory(forked);
        shownId.current = conversations.activeId();
        resetViewState("已从此处分叉为新会话");
        setFocusSeq((seq) => seq + 1);
      },
      () => {
        forkLock.current = false;
        if (mounted.current) setActionError("分叉会话失败，请重试。");
      },
    );
  };

  /** The user entry of the turn a reply closes: what a regeneration sends again, images included (F6). */
  const turnUserEntry = (reply: Entry): Entry | null => {
    const index = entries.findIndex((candidate) => candidate.key === reply.key);
    if (index < 0) return null;
    for (let i = index - 1; i >= 0; i--) {
      const entry = entries[i]!;
      if (entry.kind === "user") return entry;
    }
    return null;
  };

  /** Regenerates a reply: fork the conversation up to the turn BEFORE the reply's turn, then send
   * that turn's user message again — with the chosen model when one is picked, else the configured
   * one. The fork makes regeneration non-destructive: the source conversation keeps its own tail. */
  const regenerateFromReply = (reply: Entry, model?: { providerId: string; modelId: string }) => {
    if (!forkable || forkLock.current || actionLock.current) return;
    const sessionFile = active.sessionFile!;
    const turn = turnUserEntry(reply);
    if (!turn || (!turn.text && !turn.images?.length) || turn.text === IMAGE_ONLY_TEXT && !turn.images?.length) {
      setActionError("无法重新生成：这一轮没有可重发的内容。");
      return;
    }
    const text = turn.text || IMAGE_ONLY_TEXT;
    // Images of the turn ride along: a mixed turn regenerates whole, not text-only.
    const images: PromptImage[] | undefined = turn.images?.length
      ? turn.images.map((src, index) => ({
          name: turn.imageNames?.[index] ?? `image-${index + 1}`,
          mimeType: /data:([^;]+);base64,/.exec(src)?.[1] ?? "image/png",
          data: src.slice(src.indexOf(",") + 1),
        }))
      : undefined;
    const index = entries.findIndex((candidate) => candidate.key === reply.key);
    if (index < 0) return;
    const turnIndex = entries.slice(0, index + 1).filter((candidate) => candidate.kind === "user").length;
    if (turnIndex < 1) return;
    forkLock.current = true;
    setActionError("");
    void window.oab.history.fork(sessionFile, turnIndex - 1).then(
      (forked) => {
        forkLock.current = false;
        if (!mounted.current) return;
        if (!forked) {
          setActionError("重新生成失败：找不到该会话的记录，请刷新历史列表后重试。");
          return;
        }
        // Load the fork, then send the turn's message in it with the model override (if any).
        const conversationId = conversations.loadFromHistory(forked);
        shownId.current = conversationId;
        resetViewState("正在重新生成…");
        const snapshot = conversations.get(conversationId)!;
        void window.oab.agent.prompt(text, {
          conversation: forked.sessionFile || undefined,
          continued: true,
          projectId: snapshot.project?.id ?? null,
          // The fork keeps the conversation's sticky mode (F5).
          mode: snapshot.mode ?? mode,
          ...(model ? { model } : {}),
          ...(images?.length ? { images } : {}),
          ...(turn.markup && images?.length ? { markup: turn.markup } : {}),
        })
          .then((taskId) => { if (taskId !== "queued") conversations.attach(conversationId, taskId); })
          .catch(() => {
            if (!mounted.current) return;
            setActionError("重新生成发送失败，请重试。分叉的会话已保留。");
          });
      },
      () => {
        forkLock.current = false;
        if (mounted.current) setActionError("重新生成失败，分叉会话未创建，请重试。");
      },
    );
  };

  // The model list a regeneration may pick: the same options the quick switcher offers (built-ins
  // with a stored key plus custom endpoints), as provider/model id pairs.
  const regenOptions = useMemo(() => {
    if (!modelView) return [];
    const list: { providerId: string; modelId: string; label: string }[] = [];
    const seen = new Set<string>();
    for (const provider of catalog.providers) {
      if (modelView.hasApiKeys[provider.id] !== true) continue;
      for (const model of provider.models) {
        const value = `${provider.id}\n${model.id}`;
        if (seen.has(value)) continue;
        seen.add(value);
        list.push({ providerId: provider.id, modelId: model.id, label: model.name });
      }
    }
    for (const provider of modelView.customProviders) {
      for (const model of provider.models) {
        const value = `${provider.id}\n${model.id}`;
        if (seen.has(value)) continue;
        seen.add(value);
        list.push({ providerId: provider.id, modelId: model.id, label: model.name || model.id });
      }
    }
    return list;
  }, [modelView, catalog.providers]);

  const renderEntry = (entry: Entry) => {
    switch (entry.kind) {
      case "user":
        // The user row is a right-aligned column: the bubble, then its meta line (time + actions).
        return (
          <div key={entry.key} className="entry-row">
            <div className={`entry user ${entry.error ? "error" : ""}`}>
              <div className="user-bubble">
                {entry.images?.length
                  ? <UserImages
                      // A record from before the layout was kept has no markup; its image-only placeholder is not text.
                      text={entry.markup || entry.text !== IMAGE_ONLY_TEXT ? entry.text : ""}
                      markup={entry.markup}
                      names={entry.imageNames ?? []}
                      images={entry.images}
                    />
                  : <Markdown text={entry.text} />}
              </div>
              <div className="user-meta">
                {entry.at ? <time className="message-time" dateTime={new Date(entry.at).toISOString()}>{formatClock(entry.at)}</time> : null}
                <button className="message-action" title={copiedKey === entry.key ? "已复制" : "复制这条消息"} aria-label={copiedKey === entry.key ? "已复制" : "复制这条消息"} onClick={() => void copyAnswer(entry)}>
                  <PanelIcon name={copiedKey === entry.key ? "check" : "copy"} />
                </button>
              </div>
            </div>
          </div>
        );
      case "agent": {
        const model = (entry.model ?? active.model)?.modelName ?? (defaultModelName || "未配置模型");
        return (
          <div key={entry.key} className={`entry agent ${entry.error ? "error" : ""} ${entry.streaming ? "streaming" : ""}`} aria-busy={entry.streaming || undefined}>
            <Markdown text={entry.text} />
            {entry.kind === "agent" && !entry.error && turnClosed(entry) ? (
              <div className="message-footer">
                <button className="message-action" title={copiedKey === entry.key ? "已复制" : "复制回答"} aria-label={copiedKey === entry.key ? "已复制" : "复制回答"} onClick={() => void copyAnswer(entry)}>
                  <PanelIcon name={copiedKey === entry.key ? "check" : "copy"} />
                </button>
                {/* The model lives in this control: its name is the tooltip, and the menu behind it
                    regenerates with the current model or another one. A conversation that cannot be
                    forked yet still names its model, so the control stays and stays focusable; it only
                    says it cannot regenerate. */}
                <button
                  className={`message-action model-trigger ${regenMenuKey === entry.key ? "on" : ""}`}
                  aria-haspopup={forkable ? "menu" : undefined}
                  aria-expanded={forkable ? regenMenuKey === entry.key : undefined}
                  aria-disabled={!forkable}
                  title={forkable ? `由 ${model} AI 生成 · 重新生成或换模型` : `由 ${model} AI 生成 · 会话保存后才能重新生成`}
                  aria-label={forkable ? `重新生成或更换模型（当前模型：${model}）` : `当前模型：${model}（会话保存后才能重新生成）`}
                  onClick={() => { if (forkable) setRegenMenuKey(regenMenuKey === entry.key ? null : entry.key); }}
                >
                  <PanelIcon name="refresh" />
                  <PanelIcon name="down" />
                </button>
                {forkable ? (
                  <button className="message-action" title="从此回复后分叉新会话（保留这轮及之前的对话，之后独立继续）" aria-label={`从回复「${entry.text.slice(0, 30)}」后分叉新会话`} onClick={() => forkFromReply(entry)}>
                    <PanelIcon name="fork" />
                  </button>
                ) : null}
                {entry.at ? <time className="message-time" dateTime={new Date(entry.at).toISOString()}>{formatClock(entry.at)}</time> : null}
              </div>
            ) : null}
            {entry.kind === "agent" && !entry.error && regenMenuKey === entry.key ? (
              <div className="regen-menu" role="menu" aria-label="选择重新生成的模型">
                <span className="regen-model">当前模型：{model}</span>
                <button type="button" role="menuitem" className="regen-option" onClick={() => { setRegenMenuKey(null); void regenerateFromReply(entry); }}>
                  用当前模型重新生成
                </button>
                {regenOptions.map((option) => (
                  <button
                    key={`${option.providerId}\n${option.modelId}`}
                    type="button"
                    role="menuitem"
                    className="regen-option"
                    onClick={() => { setRegenMenuKey(null); void regenerateFromReply(entry, { providerId: option.providerId, modelId: option.modelId }); }}
                  >
                    {option.label}
                  </button>
                ))}
                <button type="button" role="menuitem" className="regen-option cancel" onClick={() => setRegenMenuKey(null)}>
                  取消
                </button>
              </div>
            ) : null}
          </div>
        );
      }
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
          <div key={entry.key} className={`entry result ${entry.error ? "error" : ""} ${entry.warn ? "warn" : ""}`}>
            <span className="result-dot" aria-hidden />
            <span>{entry.text}</span>
          </div>
        );
      case "browser":
        return (
          <div key={entry.key} className={`entry browser ${entry.error ? "error" : ""}`} data-receipt-status={entry.receiptStatus}>
            <span className="browser-head">
              <span className={`dot ${entry.running ? "spin" : entry.error ? "fail" : entry.receiptStatus === "ok" && !entry.incomplete ? "ok" : entry.receiptStatus === "uncertain" || entry.incomplete ? "review" : ""}`} aria-hidden />
              <span className="browser-text">{`浏览器任务 · ${entry.incomplete ? "已结束" : entry.text}`}</span>
            </span>
            {entry.issues?.length ? (
              <ul className="browser-issues" aria-label="浏览器问题摘要">
                {entry.issues.map((issue, index) => (
                  <li key={index} data-severity={issue.severity} title={browserIssueDetail(issue)}>{browserIssueLine(issue)}</li>
                ))}
              </ul>
            ) : null}
            {entry.incomplete ? <p className="browser-note">未收到完成结果</p> : null}
            {entry.receiptOutcome ? <p className="browser-note">{entry.receiptOutcome}</p> : null}
            {entry.recovery ? <p className="browser-note">{entry.recovery}</p> : null}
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

  /** One step of the task: a browser receipt row, or an execution node with its three blocks. */
  const renderStep = (entry: Entry) => {
    if (entry.kind === "browser") {
      // A browser receipt is a step of the task: the same quiet row, with its issue lines and
      // outcome notes kept underneath so a failure stays readable in place.
      return (
        <div key={entry.key} className={`entry tool browser-step ${entry.error ? "error" : ""} ${entry.running ? "running" : ""}`} data-receipt-status={entry.receiptStatus}>
          <div className="tool-block browser-step-head">
            <span className={`dot ${entry.running ? "spin" : entry.error ? "fail" : entry.receiptStatus === "uncertain" || entry.incomplete ? "review" : "ok"}`} aria-hidden />
            <span className="tool-text">{`浏览器任务 · ${entry.incomplete ? "已结束" : entry.text}`}</span>
          </div>
          {entry.issues?.length ? (
            <ul className="browser-issues" aria-label="浏览器问题摘要">
              {entry.issues.map((issue, index) => (
                <li key={index} data-severity={issue.severity} title={browserIssueDetail(issue)}>{browserIssueLine(issue)}</li>
              ))}
            </ul>
          ) : null}
          {entry.incomplete ? <p className="browser-note">未收到完成结果</p> : null}
          {entry.receiptOutcome ? <p className="browser-note">{entry.receiptOutcome}</p> : null}
          {entry.recovery ? <p className="browser-note">{entry.recovery}</p> : null}
        </div>
      );
    }
    // An execution node: a pill toggle (what ran, its state, how long), then one inset block with
    // the command, its return and the exit code. It opens while it runs and closes itself when the
    // call finishes.
    const open = nodeOverrides.get(entry.key) ?? Boolean(entry.running);
    const command = toolCommand(entry.input);
    const returned = entry.running ? "等待命令返回…" : entry.output || (entry.incomplete ? "（未收到返回）" : "（无返回）");
    const elapsed = entry.running ? now - (entry.startedAt ?? now) : entry.durationMs ?? 0;
    const recent = recentOutput(returned);
    const trimmed = recent !== returned;
    const showFull = !trimmed || fullOutputs.has(entry.key);
    return (
      <div key={entry.key} className={`entry tool node ${entry.error ? "error" : ""} ${entry.running ? "running" : ""}`} data-tool={entry.tool}>
        <button type="button" className="tool-toggle" onClick={() => toggleNode(entry.key, open)} aria-expanded={open} title={`${entry.tool} · 展开/收起命令内容、返回与退出码`}>
          <span className="tool-toggle-main">
            <PanelIcon name={TOOL_ICON[entry.tool ?? ""] ?? "page"} />
            <span className="tool-title">{entry.text}</span>
            <span className="tool-state">{toolStatusLabel(entry)}</span>
            <span className="tool-time" aria-live="off">{formatDuration(elapsed)}</span>
          </span>
          <PanelIcon name="down" />
        </button>
        {open ? (
          <div className="tool-node">
            <pre className="tool-command" aria-label="命令内容" tabIndex={0}>{command || "（无参数）"}</pre>
            <pre className="tool-output" aria-label="命令返回" tabIndex={0}>{showFull ? returned : recent}</pre>
            {trimmed ? (
              <button type="button" className="tool-more" aria-expanded={showFull} onClick={() => toggleFullOutput(entry.key)}>
                {showFull ? "仅显示最近输出" : "展开更多输出"}
              </button>
            ) : null}
            {entry.exitCode === undefined ? null : <p className="tool-exit">{`退出码 ${entry.exitCode}`}</p>}
          </div>
        ) : null}
      </div>
    );
  };

  const wideWidth = Math.min(560, panelMaxWidth);
  const wide = panelWidth >= Math.min(520, wideWidth);
  const wideAction = wide ? "收起宽视图" : "展开为宽视图";

  return (
    <div className={`agent-panel ${mode === "local" ? "local" : ""} ${variant === "newTab" ? "new-tab" : ""} ${newTabEmpty ? "empty" : ""} ${variant === "newTab" && historyOpen ? "history-column-open" : ""}`} inert={inert}>
      {variant === "newTab" && !newTabEmpty && !historyOpen ? (
        // The session surface has no page header: one control in the corner reveals the sidebar,
        // and the conversation's own actions live inside it.
        <button className="sidebar-toggle" title="展开侧边栏" aria-label="展开侧边栏" aria-expanded={historyOpen} onClick={(event) => onToggleHistory(event.currentTarget)}>
          <PanelIcon name="panelLeft" />
        </button>
      ) : null}
      {variant === "sidebar" || newTabEmpty ? (
        <div className="agent-head">
          {variant === "sidebar" && mode === "local" ? <span className="badge-local">本机</span> : null}
          {/* The new-tab surface keeps its actions in the top-left corner in every state, so they come
              before the conversation title rather than being pushed to the right. */}
          <span className="head-actions">
            {variant === "newTab" ? (
              // Tabbit-shaped: the new-tab surface keeps history in a left column behind one toggle.
              <button className={`nav ${historyOpen ? "on" : ""}`} title={historyOpen ? "收起历史会话" : "展开历史会话"} aria-label={historyOpen ? "收起历史会话" : "展开历史会话"} aria-expanded={historyOpen} aria-pressed={historyOpen} onClick={(event) => onToggleHistory(event.currentTarget)}>
                <PanelIcon name="panelLeft" />
              </button>
            ) : null}
            <button className="nav" title="新对话" aria-label="新对话" onClick={() => newConversation()} disabled={!active.running && !active.entries.length && !input && !attachments.length && !active.sessionFile}>
              <PanelIcon name="new" />
            </button>
            {variant === "sidebar" ? <button className="nav" title="历史会话" aria-label="历史会话" onClick={(event) => onToggleHistory(event.currentTarget)}>
              <PanelIcon name="history" />
            </button> : null}
            {!newTabEmpty ? <button ref={searchTriggerRef} className={`nav ${searchOpen ? "on" : ""}`} title="搜索对话" aria-label="搜索对话" aria-expanded={searchOpen} onClick={() => {
              if (searchOpen) closeSearch();
              else openSearch();
            }}>
              <PanelIcon name="search" />
            </button> : null}
            {variant === "sidebar" && wideWidth > LAYOUT.sidebarWidth ? <button className={`nav ${wide ? "on" : ""}`} title={wideAction} aria-label={wideAction} aria-pressed={wide} onClick={() => onPanelWidthChange(wide ? LAYOUT.sidebarWidth : wideWidth)}>
              <PanelIcon name={wide ? "collapse" : "expand"} />
            </button> : null}
          </span>
          {variant === "newTab" && !newTabEmpty ? <h1 className="new-tab-title" title={conversationTitle}>{conversationTitle}</h1> : null}
        </div>
      ) : null}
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
      <div className="agent-thread" data-task-id={active.taskId ?? undefined}>
        {background.length && !historyOpen ? (
          <div className="background-note" role="status">
            <span>{background.length} 个会话在后台回复</span>
            <button type="button" className="background-switch" onClick={(event) => onToggleHistory(event.currentTarget)}>查看</button>
          </div>
        ) : null}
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
                <button className="chip" onClick={() => { setDraftText("总结当前页面，并列出关键结论。"); composerRef.current?.focus(); }}>
                  <PanelIcon name="page" />
                  总结当前页
                </button>
                <button className="chip" onClick={() => { setDraftText("解释我在页面上选中的内容。"); composerRef.current?.focus(); }}>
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
            const elapsed = groupRunning ? now - startedAt : totalMs;
            const state = groupRunning ? "执行中" : block.entries.some((entry) => entry.error) ? "有失败" : block.entries.some(stepUncertain) ? "结果未确认" : "";
            const stages = runsOf(block.entries, stepKind);
            return (
              <div key={`group-${block.key}`} className="tool-group" aria-live="off">
                <button type="button" className="tool-toggle tool-group-head" onClick={() => flip(setGroupOverrides, block.key, open)} aria-expanded={open} title="展开/收起执行步骤">
                  <span className="tool-group-title">执行步骤</span>
                  {state ? <span className="tool-state">{state}</span> : null}
                  <PanelIcon name="down" />
                  <span className="tool-group-duration" aria-live="off">{`用时 ${formatDuration(elapsed)}`}</span>
                </button>
                {open ? (
                  <div className="tool-group-body">
                    {stages.map((stage) => {
                      const kind = stage.bucket as StepKind;
                      const stageOpen = stageOverrides.get(stage.key) ?? stage.entries.some((entry) => entry.running);
                      const runs = runsOf(stage.entries, (entry) => entry.kind === "browser" ? "browser" : entry.tool ?? "");
                      return (
                        <div key={`stage-${stage.key}`} className="tool-stage">
                          <button type="button" className="tool-toggle tool-stage-head" onClick={() => flip(setStageOverrides, stage.key, stageOpen)} aria-expanded={stageOpen} title="展开/收起阶段">
                            <span className="tool-toggle-main">
                              <PanelIcon name={STAGE_ICON[kind] ?? "page"} />
                              <span className="tool-title">{STAGE_LABEL[kind] ?? STAGE_LABEL.other}</span>
                              <span className="tool-state">{stageStatusLabel(stage.entries)}</span>
                            </span>
                            <PanelIcon name="down" />
                          </button>
                          {stageOpen ? (
                            <div className="tool-stage-body">
                              {runs.map((run) => {
                                // One call of its kind needs no row of its own; the node is the row.
                                if (run.entries.length === 1) return renderStep(run.entries[0]!);
                                const runOpen = runOverrides.get(run.key) ?? run.entries.some((entry) => entry.running);
                                return (
                                  <div key={`run-${run.key}`} className="tool-run">
                                    <button type="button" className="tool-toggle tool-run-head" onClick={() => flip(setRunOverrides, run.key, runOpen)} aria-expanded={runOpen} title="展开/收起同类操作">
                                      <span className="tool-toggle-main">
                                        <PanelIcon name={run.bucket === "browser" ? "globe" : TOOL_ICON[run.bucket] ?? "page"} />
                                        <span className="tool-title">{runLabel(run.bucket, run.entries.length)}</span>
                                      </span>
                                      <PanelIcon name="down" />
                                    </button>
                                    {runOpen ? <div className="tool-run-body">{run.entries.map(renderStep)}</div> : null}
                                  </div>
                                );
                              })}
                            </div>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                ) : null}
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
          <Composer
            ref={composerRef}
            placeholder={running ? "执行中…可先写下来" : variant === "newTab" ? (newTabEmpty ? (mode === "local" ? "描述要处理的网页或本机任务" : "与选中的模型对话") : "继续提问") : "输入任务，或问问当前页面"}
            ariaKeyshortcuts={variant === "newTab" ? `Enter ${SEARCH_MODIFIER}+Enter` : "Enter"}
            onChange={composerChange}
            onEnter={composerEnter}
            onKeyDown={composerKeyDown}
            onOverflow={(count) => setActionError(`一次最多发送 9 张图片，其余 ${count} 张未添加。`)}
            onReadFailure={() => setActionError("读取粘贴的图片失败，请重新粘贴。")}
            onTooLarge={(limitMb) => setActionError(`图片超过 ${limitMb} MB，未添加。`)}
            onDropped={() => setActionError("图片未能加入输入框，请点击输入框后重新粘贴。")}
            onFocus={() => setComposerActionsDismissed(false)}
            onBlur={() => setComposerComposing(false)}
            onCompositionStart={() => {
              setComposerComposing(true);
              setCompletions(null);
            }}
            onCompositionEnd={() => setComposerComposing(false)}
          />
          {tabPicker && (
            <div className="tab-picker" role="listbox" aria-label="引用已打开的标签页" ref={tabPickerRef} onKeyDown={tabPickerKeyDown}>
              <button type="button" role="option" aria-selected={false} onClick={() => pickTabs(tabPicker)}>
                <PanelIcon name="expand" />
                <span className="tab-picker-title">所有已打开标签页 ({tabPicker.length})</span>
              </button>
              {tabPicker.map((tab) => (
                <button key={tab.id} type="button" role="option" aria-selected={false} title={tab.url} onClick={() => pickTabs([tab])}>
                  <PanelIcon name="page" />
                  <span className="tab-picker-title">{tab.title || tab.url}</span>
                  <span className="tab-picker-host">{hostOf(tab.url) || tab.url}</span>
                </button>
              ))}
              {tabPicker.length === 0 ? <div className="tab-picker-empty">没有可引用的网页标签页</div> : null}
            </div>
          )}
          {variant === "newTab" && !newTabEmpty ? (
            // The session surface's toolbar: reference, mode, project and model as pills on the left,
            // the token meter and the send control on the right.
            <div className="agent-bar session-bar">
              <div className="bar-left">
                <button type="button" className="bar-pill" title="添加引用内容" aria-label="添加引用内容" aria-haspopup="listbox" aria-expanded={Boolean(tabPicker)} disabled={busy} onClick={openTabPicker}>
                  <span className="bar-at" aria-hidden>@</span>
                </button>
                <div className="mode-pills" role="group" aria-label="权限模式">
                  {(["chat", "local"] as const).map((value) => {
                    // The pills say which mode this conversation actually runs in, and stay reachable
                    // when they cannot change it, so the reason is readable without hovering a dead control.
                    const locked = busy || running || modeLocked;
                    return (
                      <button
                        key={value}
                        type="button"
                        aria-pressed={(stickyMode ?? mode) === value}
                        aria-disabled={locked}
                        className="bar-pill"
                        title={running ? "任务运行中不能切换模式" : modeLocked ? `本会话固定为「${MODE_LABEL[stickyMode]}」模式，切换只对之后的新会话生效` : busy ? "正在读取状态或切换项目，稍后再切换模式" : value === "chat" ? "问答搜索，快速浏览或跳转网页" : "本机执行，处理文件、代码并操作浏览器"}
                        aria-label={MODE_LABEL[value]}
                        onClick={() => { if (!locked) chooseMode(value); }}
                      >
                        <PanelIcon name={value} />
                      </button>
                    );
                  })}
                </div>
                <ProjectPicker
                  project={active.project}
                  disabled={busy}
                  onError={setActionError}
                  onPendingChange={setProjectPending}
                  onSelected={() => {
                    resetViewState("");
                    setFocusSeq((seq) => seq + 1);
                  }}
                />
              </div>
              <div className="bar-right">
                <ModelSwitcher id="agent-model-switcher" view={modelView} onOpenSettings={onOpenSettings} onSave={onModelSave} onError={setActionError} />
                {usage.input + usage.output > 0 ? (
                  // A meter, not a control: it shows a real total and does nothing when pressed.
                  <span className="bar-pill static" role="img" title={`本对话累计 token：${formatTokens(usage.input)} in / ${formatTokens(usage.output)} out`} aria-label={`本对话累计 token：${formatTokens(usage.input)} in / ${formatTokens(usage.output)} out`}>
                    <PanelIcon name="gauge" />
                  </span>
                ) : null}
                {running ? (
                  <button className="stop" title={stopPending ? "等待 Agent 确认停止" : "停止当前任务"} aria-label={stopPending ? "正在停止，等待确认" : "停止当前任务"} aria-disabled={stopPending} onClick={() => void stop()}>
                    <PanelIcon name="stop" />
                  </button>
                ) : (
                  <button className="send" title="发送（Enter）" aria-label="发送" onClick={submit} disabled={(!draft && !attachments.length) || busy}>
                    <PanelIcon name="send" />
                  </button>
                )}
              </div>
            </div>
          ) : (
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
                title={running ? "任务运行中不能切换模式" : modeLocked ? `本会话固定为「${MODE_LABEL[stickyMode]}」模式，切换只对之后的新会话生效` : "模式在下发任务时生效"}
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
            <ProjectPicker
              project={active.project}
              disabled={busy}
              onError={setActionError}
              onPendingChange={setProjectPending}
              onSelected={() => {
                resetViewState("");
                setFocusSeq((seq) => seq + 1);
              }}
            />
            <div className="agent-foot">
              <ModelSwitcher id="agent-model-switcher" view={modelView} onOpenSettings={onOpenSettings} onSave={onModelSave} onError={setActionError} />
              {usage.input + usage.output > 0 ? (
                <span className="agent-tokens" title="本对话累计 token">
                  {formatTokens(usage.input)} in / {formatTokens(usage.output)} out
                </span>
              ) : null}
            </div>
            {running || modeLocked ? (
              <span className="mode-locked" title={running ? "任务运行中，后续输入将在任务结束后排队发送" : "本会话固定此模式"}>
                {MODE_LABEL[stickyMode ?? mode]}
              </span>
            ) : null}
            {running ? (
              <button className="stop" title={stopPending ? "等待 Agent 确认停止" : "停止当前任务"} aria-label={stopPending ? "正在停止，等待确认" : "停止当前任务"} aria-disabled={stopPending} onClick={() => void stop()}>
                <PanelIcon name="stop" />
              </button>
            ) : (
              <button className="send" title="发送（Enter）" aria-label="发送" onClick={submit} disabled={(!draft && !attachments.length) || busy}>
                <PanelIcon name="send" />
              </button>
            )}
          </div>
          )}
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
