// Owns one agent utility process per window: starts it, carries settings and the tab registry to it,
// relays prompts in and events out, records every task, and makes "stop" mean "kill the process"
// when the agent does not yield. Several conversations may run at once (ADR 0013): every event
// carries the prompt it belongs to, and this class maps prompts to task records.

import { MessageChannelMain, utilityProcess, type MessagePortMain, type UtilityProcess } from "electron";
import { createRequire } from "node:module";
import type { AgentEvent, AgentFork, AgentMode, AgentSettings, AgentToHost, DiscoverModelsRequest, DiscoverModelsResult, ModelCatalogProvider } from "@oab/agent-core";
import type { AgentState, ProjectRef, PromptImage } from "../shared/ipc";
import type { TabManager } from "./tabs";
import type { TaskStore } from "./task-store";

const require = createRequire(import.meta.url);
const WORKER_PATH = require.resolve("@oab/agent-core/worker");
/** Grace period after a cancel before the process is killed outright. */
const CANCEL_GRACE_MS = 2_000;
/** Upper bound for one offline catalog build; without it a stuck worker leaves the settings page
 * loading forever (the renderer only gets an answer when the worker responds). */
const CATALOG_TIMEOUT_MS = 30_000;
/** Upper bound for a session-file fork; it is local file I/O, so anything longer is a stuck worker. */
const FORK_TIMEOUT_MS = 10_000;

export interface AgentProcessOptions {
  debuggingPort: number;
  /** Directory for the agent's own state and conversation files. */
  agentDir: string;
  /** This window's network log directory (ADR 0008); the agent reads it with ordinary file tools. */
  networkDir: string;
  /** Current agent-facing settings; re-read on every start and on `updateSettings`. */
  settings(): Promise<AgentSettings>;
  tabs: TabManager;
  tasks: TaskStore;
  onEvent(taskId: string | null, event: AgentEvent): void;
  onState(state: AgentState): void;
  onMode(mode: AgentMode): void;
}

export class AgentProcess {
  private child: UtilityProcess | null = null;
  private port: MessagePortMain | null = null;
  private state: AgentState = "stopped";
  private mode: AgentMode;
  private nextPromptId = 1;
  /** In-flight prompts: prompt id -> task record id, and the reverse for cancel. */
  private readonly tasksByPrompt = new Map<number, string>();
  private readonly promptsByTask = new Map<string, number>();
  private readonly cancelTimers = new Map<number, NodeJS.Timeout>();
  /** In-flight start, so two quick prompts share one process launch. */
  private starting: Promise<void> | null = null;
  /** Pending modelCatalog/fork requests by requestId; resolved by the matching worker response,
   * rejected by a process exit so no caller is left waiting. */
  private readonly pendingRequests = new Map<number, { kind: "catalog" | "discover" | "fork"; settle: (message: AgentToHost) => void }>();
  private nextRequestId = 1;
  /** Offline catalog, cached for the process lifetime; a restart rebuilds it from pi's bundled data. */
  private catalogCache: ModelCatalogProvider[] | null = null;

  constructor(private readonly options: AgentProcessOptions) {
    options.tabs.onChange(() => this.pushTabs());
    this.mode = "chat";
  }

  /** Starts the process if it is not running. Safe to call repeatedly. */
  start(): Promise<void> {
    if (this.child) return Promise.resolve();
    if (this.starting) return this.starting;
    this.starting = (async () => {
      const settings = await this.options.settings();
      const { port1, port2 } = new MessageChannelMain();
      const child = utilityProcess.fork(WORKER_PATH, [], { stdio: "pipe", serviceName: "oab-agent" });
      child.stdout?.on("data", (d: Buffer) => process.stdout.write(`[agent] ${d}`));
      child.stderr?.on("data", (d: Buffer) => process.stderr.write(`[agent] ${d}`));
      child.on("exit", () => this.handleExit());
      port1.on("message", (event: Electron.MessageEvent) => this.handleMessage(event.data));
      port1.start();
      child.postMessage({ type: "init", debuggingPort: this.options.debuggingPort, settings, agentDir: this.options.agentDir, networkDir: this.options.networkDir }, [port2]);
      this.child = child;
      this.port = port1;
      this.setState("idle");
    })().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  /** Runs one prompt and resolves to its task record id, which the renderer routes events by.
   * `images` (already validated by the IPC handler) are stored with the task and sent to the agent. */
  async prompt(text: string, options: { conversation?: string; continued?: boolean; project?: ProjectRef | null; images?: PromptImage[]; markup?: string } = {}): Promise<string> {
    const { project = null, images, markup, ...resume } = options;
    await this.start();
    if (!this.port) throw new Error("agent process unavailable");
    this.pushTabs();
    // The model the task actually runs with is resolved once, from the settings in effect now;
    // saving settings mid-run never rewrites this record.
    const settings = await this.options.settings();
    const model = {
      providerId: settings.provider.id,
      providerName: settings.provider.name || settings.provider.id,
      modelId: settings.provider.model,
      modelName: this.modelName(settings),
    };
    const task = this.options.tasks.begin({
      text,
      mode: this.mode,
      ...model,
      ...(project ? { projectId: project.id, projectName: project.name, projectPath: project.path } : {}),
      ...(images?.length ? { images, ...(markup ? { markup } : {}) } : {}),
    });
    // Announce the resolved model with the task established but before the prompt reaches the
    // worker, so the panel and the task log can say which model is actually answering.
    const modelEvent: AgentEvent = { kind: "model", ...model };
    this.options.onEvent(task.id, modelEvent);
    this.options.tasks.append(task.id, modelEvent);
    const promptId = this.nextPromptId++;
    this.tasksByPrompt.set(promptId, task.id);
    this.promptsByTask.set(task.id, promptId);
    this.setState("running");
    this.port.postMessage({ type: "prompt", id: promptId, text, mode: this.mode, ...resume, ...(project ? { projectPath: project.path } : {}), ...(images?.length ? { images } : {}) });
    return task.id;
  }

  /** Best-effort display name: the cached catalog's model name, else the custom config's, else the id. */
  private modelName(settings: AgentSettings): string {
    const custom = settings.provider.custom?.models.find((model) => model.id === settings.provider.model);
    const builtin = this.catalogCache?.find((provider) => provider.id === settings.provider.id)?.models.find((model) => model.id === settings.provider.model);
    return custom?.name ?? builtin?.name ?? settings.provider.model;
  }

  /** Releases conversations that are not running; a prompt without a conversation file starts fresh. */
  reset(): void {
    this.port?.postMessage({ type: "reset" });
  }

  /** Releases one idle conversation so the shell can delete its session file. */
  releaseConversation(sessionFile: string): void {
    this.port?.postMessage({ type: "release", sessionFile });
  }

  /** True when a fork of a saved conversation is refused because a turn of it is executing now. */
  runningTaskIds(): Set<string> {
    return new Set(this.tasksByPrompt.values());
  }

  /** Creates a fork of a saved conversation's session file in the worker and resolves to the new
   * file path with the user-turn counts the shell cross-checks. The source is never modified; see
   * protocol.ts AgentFork for the turn semantics. */
  async forkConversation(request: Omit<AgentFork, "type" | "requestId">): Promise<{ sessionFile: string; sourceTurns: number; forkedTurns: number }> {
    await this.start();
    const port = this.port;
    if (!port) throw new Error("agent process unavailable");
    const requestId = this.nextRequestId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(requestId);
        reject(new Error(`分叉会话请求超时（${FORK_TIMEOUT_MS / 1000} 秒）`));
      }, FORK_TIMEOUT_MS);
      timer.unref();
      this.pendingRequests.set(requestId, {
        kind: "fork",
        settle: (message) => {
          clearTimeout(timer);
          if (message.type === "fork.result") resolve({ sessionFile: message.sessionFile, sourceTurns: message.sourceTurns, forkedTurns: message.forkedTurns });
          else if (message.type === "fork.failure") reject(new Error(message.message));
        },
      });
      port.postMessage({ type: "fork", requestId, ...request });
    });
  }

  /** Pushes the current settings; open conversations are dropped so the next prompt uses them. */
  async updateSettings(): Promise<void> {
    if (!this.port) return;
    this.port.postMessage({ type: "settings", settings: await this.options.settings() });
  }

  /** Aborts the prompt behind a task; other conversations keep running. Fallback: if the worker has
   * not yielded within CANCEL_GRACE_MS (stuck event loop, hung model stream) the process is killed
   * outright, which also ends every other conversation running in it — all recorded as failed. */
  cancel(taskId: string): void {
    const promptId = this.promptsByTask.get(taskId);
    if (promptId === undefined) return;
    this.port?.postMessage({ type: "cancel", id: promptId });
    const timer = setTimeout(() => this.kill(), CANCEL_GRACE_MS);
    timer.unref();
    this.cancelTimers.set(promptId, timer);
  }

  /** The offline built-in catalog, answered by the agent process and cached per process lifetime.
   * A request that never gets a worker response rejects after CATALOG_TIMEOUT_MS instead of
   * leaving the settings page loading forever. */
  async modelCatalog(): Promise<ModelCatalogProvider[]> {
    if (this.catalogCache) return this.catalogCache;
    await this.start();
    const port = this.port;
    if (!port) throw new Error("agent process unavailable");
    const requestId = this.nextRequestId++;
    const providers = await new Promise<ModelCatalogProvider[]>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(requestId);
        reject(new Error(`模型目录请求超时（${CATALOG_TIMEOUT_MS / 1000} 秒）`));
      }, CATALOG_TIMEOUT_MS);
      timer.unref();
      this.pendingRequests.set(requestId, {
        kind: "catalog",
        settle: (message) => {
          clearTimeout(timer);
          if (message.type === "modelCatalog.result") resolve(message.providers);
          else if (message.type === "modelCatalog.failure") reject(new Error(message.message));
        },
      });
      port.postMessage({ type: "modelCatalog.list", requestId });
    });
    this.catalogCache = providers;
    return providers;
  }

  /** Fetches a custom endpoint's model list through the agent process. */
  async discoverModels(request: DiscoverModelsRequest): Promise<DiscoverModelsResult> {
    await this.start();
    const port = this.port;
    if (!port) throw new Error("agent process unavailable");
    const requestId = this.nextRequestId++;
    return new Promise<DiscoverModelsResult>((resolve) => {
      this.pendingRequests.set(requestId, {
        kind: "discover",
        settle: (message) => {
          if (message.type === "modelCatalog.discoverResult") resolve(message.result);
          else resolve({ status: "network", message: "agent process 已退出" });
        },
      });
      port.postMessage({ type: "modelCatalog.discover", requestId, request });
    });
  }

  /** Hard stop: the agent process is the only thing that dies; the browser keeps running. */
  kill(): void {
    this.child?.kill();
  }

  currentState(): AgentState {
    return this.state;
  }

  currentMode(): AgentMode {
    return this.mode;
  }

  /** Applies to prompts sent from now on; running conversations keep their mode (ADR 0013). */
  setMode(mode: AgentMode): void {
    this.mode = mode;
    this.options.onMode(mode);
  }

  private handleMessage(message: unknown): void {
    const msg = message as AgentToHost;
    if (msg.type === "tabs.request") this.pushTabs();
    else if (msg.type === "fork.result" || msg.type === "fork.failure" || msg.type === "modelCatalog.result" || msg.type === "modelCatalog.failure" || msg.type === "modelCatalog.discoverResult") {
      const pending = this.pendingRequests.get(msg.requestId);
      if (pending) {
        this.pendingRequests.delete(msg.requestId);
        pending.settle(msg);
      }
    } else if (msg.type === "event") {
      const promptId = msg.id;
      const taskId = promptId === null ? null : this.tasksByPrompt.get(promptId) ?? null;
      const event = msg.event;
      this.options.onEvent(taskId, event);
      // Streamed text is transient: the final `message` event is what the history replays.
      if (taskId && event.kind !== "text_delta") this.options.tasks.append(taskId, event);
      if (event.kind === "session" && taskId) this.options.tasks.attachSession(taskId, event.sessionFile);
      if (event.kind === "done" || event.kind === "cancelled" || event.kind === "error") {
        if (promptId !== null) this.finishPrompt(promptId, event.kind === "done" ? "done" : event.kind === "cancelled" ? "cancelled" : "failed", "sessionFile" in event && event.sessionFile ? { sessionFile: event.sessionFile } : {});
      }
    }
  }

  private pushTabs(): void {
    if (!this.port) return;
    this.port.postMessage({ type: "tabs", tabs: this.options.tabs.listForAgent(), activeTabId: this.options.tabs.activeTabId() });
  }

  /** Closes the task behind a prompt and returns to idle when nothing else is in flight. */
  private finishPrompt(promptId: number, outcome: "done" | "cancelled" | "failed", sessionFile: { sessionFile?: string } = {}): void {
    const timer = this.cancelTimers.get(promptId);
    if (timer) clearTimeout(timer);
    this.cancelTimers.delete(promptId);
    const taskId = this.tasksByPrompt.get(promptId);
    if (taskId) this.options.tasks.finish(taskId, outcome, sessionFile);
    this.tasksByPrompt.delete(promptId);
    if (taskId) this.promptsByTask.delete(taskId);
    if (this.tasksByPrompt.size === 0) this.setState("idle");
  }

  private handleExit(): void {
    this.child = null;
    this.port = null;
    this.catalogCache = null;
    for (const pending of this.pendingRequests.values()) {
      if (pending.kind === "catalog") pending.settle({ type: "modelCatalog.failure", requestId: 0, message: "agent process stopped" });
      else if (pending.kind === "fork") pending.settle({ type: "fork.failure", requestId: 0, message: "agent process stopped" });
      else pending.settle({ type: "modelCatalog.discoverResult", requestId: 0, result: { status: "network", message: "agent process 已退出" } });
    }
    this.pendingRequests.clear();
    for (const taskId of this.tasksByPrompt.values()) {
      this.options.onEvent(taskId, { kind: "error", id: null, message: "agent process stopped" });
      this.options.tasks.finish(taskId, "failed");
    }
    for (const timer of this.cancelTimers.values()) clearTimeout(timer);
    this.tasksByPrompt.clear();
    this.promptsByTask.clear();
    this.cancelTimers.clear();
    this.setState("stopped");
  }

  private setState(state: AgentState): void {
    this.state = state;
    this.options.onState(state);
  }
}
