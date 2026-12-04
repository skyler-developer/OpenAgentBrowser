// Owns one agent utility process per window: starts it, carries settings and the tab registry to it,
// relays prompts in and events out, records every task, and makes "stop" mean "kill the process"
// when the agent does not yield.

import { MessageChannelMain, utilityProcess, type MessagePortMain, type UtilityProcess } from "electron";
import { createRequire } from "node:module";
import type { AgentEvent, AgentMode, AgentSettings } from "@oab/agent-core";
import type { AgentState } from "../shared/ipc";
import type { TabManager } from "./tabs";
import type { TaskStore } from "./task-store";

const require = createRequire(import.meta.url);
const WORKER_PATH = require.resolve("@oab/agent-core/worker");
/** Grace period after a cancel before the process is killed outright. */
const CANCEL_GRACE_MS = 2_000;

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
  private cancelTimer: NodeJS.Timeout | null = null;
  /** The task record of the prompt in flight. */
  private taskId: string | null = null;
  /** In-flight start, so two quick prompts share one process launch. */
  private starting: Promise<void> | null = null;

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

  async prompt(text: string, resume?: string | null): Promise<void> {
    await this.start();
    if (!this.port) return;
    if (resume === null) this.reset();
    this.pushTabs();
    const task = this.options.tasks.begin({ text, mode: this.mode });
    this.taskId = task.id;
    this.setState("running");
    this.port.postMessage({ type: "prompt", id: this.nextPromptId++, text, mode: this.mode, ...(resume ? { resume } : {}) });
  }

  /** Starts a fresh conversation: the next prompt does not see the earlier messages. */
  reset(): void {
    this.port?.postMessage({ type: "reset" });
  }

  /** Pushes the current settings; open conversations are dropped so the next prompt uses them. */
  async updateSettings(): Promise<void> {
    if (!this.port) return;
    this.port.postMessage({ type: "settings", settings: await this.options.settings() });
  }

  cancel(): void {
    this.port?.postMessage({ type: "cancel" });
    this.cancelTimer = setTimeout(() => this.kill(), CANCEL_GRACE_MS);
    this.cancelTimer.unref();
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

  setMode(mode: AgentMode): void {
    if (this.state === "running") throw new Error("cannot switch mode while the agent is working");
    this.mode = mode;
    this.options.onMode(mode);
  }

  private handleMessage(message: unknown): void {
    const msg = message as { type: string; event?: AgentEvent };
    if (msg.type === "tabs.request") this.pushTabs();
    else if (msg.type === "event" && msg.event) {
      this.options.onEvent(this.taskId, msg.event);
      // Streamed text is transient: the final `message` event is what the history replays.
      if (this.taskId && msg.event.kind !== "text_delta") this.options.tasks.append(this.taskId, msg.event);
      const event = msg.event;
      if (event.kind === "session" && this.taskId) this.options.tasks.attachSession(this.taskId, event.sessionFile);
      if (event.kind === "done" || event.kind === "cancelled" || event.kind === "error") {
        const outcome = event.kind === "done" ? "done" : event.kind === "cancelled" ? "cancelled" : "failed";
        const sessionFile = "sessionFile" in event && event.sessionFile ? { sessionFile: event.sessionFile } : {};
        if (this.taskId) this.options.tasks.finish(this.taskId, outcome, sessionFile);
        this.taskId = null;
        this.setState("idle");
        if (this.cancelTimer) clearTimeout(this.cancelTimer);
      }
    }
  }

  private pushTabs(): void {
    if (!this.port) return;
    this.port.postMessage({ type: "tabs", tabs: this.options.tabs.listForAgent(), activeTabId: this.options.tabs.activeTabId() });
  }

  private handleExit(): void {
    this.child = null;
    this.port = null;
    if (this.state === "running") this.options.onEvent(this.taskId, { kind: "error", id: null, message: "agent process stopped" });
    if (this.taskId) this.options.tasks.finish(this.taskId, "failed");
    this.taskId = null;
    this.setState("stopped");
  }

  private setState(state: AgentState): void {
    this.state = state;
    this.options.onState(state);
  }
}
