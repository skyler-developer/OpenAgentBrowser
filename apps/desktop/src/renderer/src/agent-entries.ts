import type { AgentEvent, AgentMode, ConversationDetail, TaskOutcome } from "../../shared/ipc";

// Pure entry model for the Agent panel: one entry per user message, mode line, tool call, agent
// reply or result, built from agent events. Shared by the panel and the conversation store, so
// background conversations record the same rows the live panel would show (ADR 0013).
export interface Entry {
  key: number;
  kind: "user" | "agent" | "tool" | "handoff" | "mode" | "file" | "result" | "blocked" | "browser";
  text: string;
  /** User rows: data URLs of the images pasted with the prompt, in attachment order. */
  images?: string[];
  /** User rows: the prompt's text form with each image as `@name` where it sat; absent when unknown. */
  markup?: string;
  /** User rows: file names of the pasted images, in the same order as `images`. */
  imageNames?: string[];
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
  /** Agent rows: model that produced this reply, retained when a later turn switches models. */
  model?: TaskModelInfo;
  /** Result rows: the turn ended with warnings or something awaiting the user (hand-off, review). */
  warn?: boolean;
  /** Browser rows: the request id this row tracks; browser-receipt events update the row in place. */
  requestId?: string;
  /** Browser rows: the receipt's status; queued/running keep the row's live dot spinning. */
  receiptStatus?: BrowserReceiptStatus;
  /** Browser rows: the receipt's issues, for the compact one-line summary under the row. */
  issues?: BrowserIssue[];
  /** Browser rows: the receipt's outcome phrase, when the event carries one. */
  receiptOutcome?: string;
  /** Browser rows: the receipt's recovery hint, when the event carries one. */
  recovery?: string;
}

export const MODE_LABEL: Record<AgentMode, string> = { chat: "对话", local: "本机" };

export const OUTCOME_LABEL: Record<TaskOutcome, string> = {
  done: "完成",
  "done-warnings": "完成但有警告",
  "needs-handoff": "需要接管",
  "needs-review": "结果待核对",
  cancelled: "已停止",
  failed: "失败",
};

/** Text of a prompt that carried images but no typed text. It is what the model and the task record
 * see (a task needs a non-empty text for its title); the user bubble renders it as images only. */
export const IMAGE_ONLY_TEXT = "（只发送了图片）";

/** The browser-receipt agent event, as a type alias so the renderer speaks the contract's shape. */
export type BrowserReceiptEvent = Extract<AgentEvent, { kind: "browser-receipt" }>;
export type BrowserReceiptStatus = BrowserReceiptEvent["status"];
export type BrowserIssue = NonNullable<BrowserReceiptEvent["issues"]>[number];

/** Chinese status labels for the browser rows and the panel's running status line. */
export const RECEIPT_STATUS_LABEL: Record<BrowserReceiptStatus, string> = {
  queued: "等待执行",
  running: "运行中",
  ok: "完成",
  error: "失败",
  uncertain: "结果待核对",
};

/** Status line for the current prompt only; an older request cannot hide an active one. */
export function browserPhaseLabel(statuses: Iterable<BrowserReceiptStatus>): string | null {
  const current = new Set(statuses);
  if (current.has("running")) return "浏览器任务运行中";
  if (current.has("queued")) return "浏览器任务等待执行";
  if (current.has("uncertain")) return "浏览器任务结果待核对，请核对后再继续";
  return null;
}

const SEVERITY_LABEL: Record<string, string> = { error: "错误", warning: "警告", info: "提示" };

/** One compact line per browser issue: severity, code, where it happened, recoverability. */
export function browserIssueLine(issue: BrowserIssue): string {
  const parts = [SEVERITY_LABEL[issue.severity] ?? issue.severity, issue.code];
  if (issue.operation) parts.push(issue.operation);
  if (issue.origin) parts.push(issue.origin);
  parts.push(issue.recoverable ? "可恢复" : "不可恢复");
  return parts.join(" · ");
}

/** Full issue context for the row's tooltip, kept out of the row itself: details, page, time. */
export function browserIssueDetail(issue: BrowserIssue): string {
  const lines = [browserIssueLine(issue)];
  if (issue.details) lines.push(issue.details);
  if (issue.pageUrl) lines.push(issue.pageUrl);
  lines.push(new Date(issue.timestamp).toLocaleString());
  return lines.join("\n");
}

function browserOutcomeLine(outcome: BrowserReceiptEvent["outcome"]): string {
  const parts: string[] = [];
  if (outcome.url) parts.push(outcome.urlChanged ? `已转到 ${outcome.url}` : outcome.url);
  if (outcome.openedPages.length) parts.push(`打开 ${outcome.openedPages.length} 个标签`);
  if (outcome.closedPages.length) parts.push(`关闭 ${outcome.closedPages.length} 个标签`);
  return parts.join(" · ");
}

function browserRecoveryLine(recovery: BrowserReceiptEvent["recovery"]): string {
  const source = recovery.cancellation ? {
    stop: "用户停止",
    deadline: "执行超时",
    worker_exit: "执行进程退出",
    transport_closed: "连接中断",
    finish: "浏览器任务结束",
  }[recovery.cancellation.source] : null;
  const parts = [source ? `${source}（${recovery.cancellation?.phase === "queued" ? "排队中" : "执行中"}）` : ""];
  if (recovery.retainedTabIds.length) parts.push(`保留 ${recovery.retainedTabIds.length} 个标签`);
  if (recovery.pageStillResponsive === false) parts.push("页面已失去响应");
  return parts.filter(Boolean).join(" · ");
}

/** Friendly one-line summaries for the tool-step blocks (A3). */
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

/** Shared tool-detail block: friendly name, raw tool name, arguments and (end events) the result.
 * `{}` / `[]` from a no-argument tool reads as "(无参数)" instead of a confusing empty object. */
export function toolDetail(tool: string | undefined, input: string | undefined, output?: string): string {
  const empty = !input || /^\s*(\{\s*\}|\[\s*\])\s*$/.test(input);
  const lines = [`${TOOL_LABEL[tool ?? ""] ?? tool ?? ""}（${tool ?? ""}）`, `参数：${empty ? "（无参数）" : input}`];
  if (output) lines.push(`结果：${output}`);
  return lines.join("\n");
}

/** Compact token totals for the footer: 12.3k in / 0.8k out. */
export function formatTokens(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}k`;
  return String(count);
}

export interface TaskCounters {
  startedAt: number;
  tools: number;
  files: number;
}

/** The model one task actually ran with (the `model` event / turn metadata; never a key). */
export interface TaskModelInfo {
  providerId: string;
  providerName: string;
  modelId: string;
  modelName: string;
}

/** One summary line per task: outcome, elapsed time (when known), tool calls, files produced.
 * `startedAt` stays 0 for prompts sent outside the panel (e.g. straight through the agent API). */
export function outcomeLine(outcome: TaskOutcome, task: TaskCounters): string {
  const parts: string[] = [];
  if (task.startedAt > 0) parts.push(`${((Date.now() - task.startedAt) / 1000).toFixed(1)}s`);
  parts.push(`${task.tools} 次工具调用`);
  if (task.files) parts.push(`${task.files} 个文件`);
  return `${OUTCOME_LABEL[outcome]} · ${parts.join(" · ")}`;
}

/** Turns an agent event into panel entries and updates the task counters. */
export function entriesFor(event: AgentEvent, key: { current: number }, task: TaskCounters): Entry[] {
  switch (event.kind) {
    case "handoff": {
      const tabs = event.tabIds?.length ? `（涉及 ${event.tabIds.length} 个标签页）` : "";
      return [{ key: ++key.current, kind: "handoff", text: `${event.reason} 请你亲手完成这一步，然后告诉 Agent 继续。${tabs}` }];
    }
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
    case "browser-receipt": {
      const issues = event.issues ?? [];
      return [{
        key: ++key.current,
        kind: "browser",
        text: RECEIPT_STATUS_LABEL[event.status],
        requestId: event.requestId,
        receiptStatus: event.status,
        running: event.status === "queued" || event.status === "running",
        error: event.status === "error",
        ...(issues.length ? { issues } : {}),
        ...(browserOutcomeLine(event.outcome) ? { receiptOutcome: browserOutcomeLine(event.outcome) } : {}),
        ...(browserRecoveryLine(event.recovery) ? { recovery: browserRecoveryLine(event.recovery) } : {}),
      }];
    }
    case "done": {
      const outcome = event.completion ?? "done";
      return [{
        key: ++key.current,
        kind: "result",
        text: outcomeLine(outcome, task),
        warn: outcome === "done-warnings" || outcome === "needs-handoff" || outcome === "needs-review",
      }];
    }
    case "cancelled":
      return [{ key: ++key.current, kind: "result", text: outcomeLine("cancelled", task) }];
    case "text_delta":
    case "usage":
    case "session":
    case "model":
    case "queued":
    case "queued-dropped":
      return [];
  }
}

/** Folds a browser-receipt event into an entry list: the row of the same request id updates in
 * place (queued → running → a terminal status), the first event for a request id starts its row.
 * The live store and the history replay both go through here, so a row is one line per request. */
export function applyBrowserReceipt(entries: readonly Entry[], event: BrowserReceiptEvent, key: { current: number }): Entry[] {
  const index = entries.findIndex((entry) => entry.kind === "browser" && entry.requestId === event.requestId);
  const fresh = entriesFor(event, key, { startedAt: 0, tools: 0, files: 0 })[0]!;
  if (index === -1) return [...entries, fresh];
  const previous = entries[index]!;
  const updated: Entry = {
    ...previous,
    text: fresh.text,
    running: fresh.running,
    error: fresh.error,
    receiptStatus: fresh.receiptStatus,
    issues: fresh.issues ?? [],
    receiptOutcome: fresh.receiptOutcome,
    recovery: fresh.recovery,
  };
  return entries.map((entry, position) => position === index ? updated : entry);
}

/** Replay retained turns in order. Each turn already shows its outcome, so omit closing result rows.
 * The last turn with recorded model metadata supplies the conversation's model. */
export function replayEntries(conversation: ConversationDetail) {
  const key = { current: 0 };
  const usage = { input: 0, output: 0 };
  let entries: Entry[] = [];
  let model: TaskModelInfo | null = null;
  for (const turn of conversation.turns) {
    const counters: TaskCounters = { startedAt: 0, tools: 0, files: 0 };
    const inputs = new Map<string, string | undefined>();
    const turnModel: TaskModelInfo | null = turn.modelId ? {
      providerId: turn.providerId ?? "",
      providerName: turn.providerName ?? turn.providerId ?? "",
      modelId: turn.modelId,
      modelName: turn.modelName ?? turn.modelId,
    } : null;
    entries.push({ key: ++key.current, kind: "user", text: turn.text, ...(turn.images?.length ? { images: turn.images, ...(turn.imageNames ? { imageNames: turn.imageNames } : {}), ...(turn.markup ? { markup: turn.markup } : {}) } : {}) });
    for (const event of turn.events) {
      if (event.kind === "usage") {
        usage.input += event.input;
        usage.output += event.output;
        continue;
      }
      if (event.kind === "session" || event.kind === "model" || event.kind === "done" || event.kind === "cancelled") continue;
      if (event.kind === "browser-receipt") {
        // Receipts of one request id fold into one row, exactly as the live store does.
        entries = applyBrowserReceipt(entries, event, key);
        continue;
      }
      if (event.kind === "tool") {
        if (event.phase === "start") {
          inputs.set(event.callId, event.input);
        } else {
          entries.push(...entriesFor(event, key, counters).map((entry) => ({ ...entry, input: inputs.get(event.callId) })));
        }
        continue;
      }
      entries.push(...entriesFor(event, key, counters)
        .filter((entry) => entry.kind !== "result")
        .map((entry) => entry.kind === "agent" && turnModel ? { ...entry, model: turnModel } : entry));
    }
    // The turn's mode, model, outcome and time close the turn, below everything it produced, as the
    // live result line does; showing them above the reply read as a caption on the user's message.
    entries.push({
      key: ++key.current,
      kind: "mode",
      text: [
        MODE_LABEL[turn.mode],
        turn.modelName,
        turn.outcome ? OUTCOME_LABEL[turn.outcome] : "未完成",
        new Date(turn.startedAt).toLocaleString(),
      ].filter(Boolean).join(" · "),
    });
    if (turnModel) model = turnModel;
  }
  if (!conversation.sessionFile) {
    entries.push({ key: ++key.current, kind: "mode", text: "该任务没有保存会话记录，新的提问会开启新对话。" });
  }
  return { entries, usage, lastKey: key.current, model };
}
