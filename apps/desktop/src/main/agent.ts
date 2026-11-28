// Owns the agent utility process: starts it, carries the tab registry to it, relays prompts in and
// events out, and makes "stop" mean "kill the process" when the agent does not yield.

import { MessageChannelMain, utilityProcess, type UtilityProcess, type MessagePortMain } from "electron";
import { createRequire } from "node:module";
import type { AgentEvent } from "@oab/agent-core";
import type { AgentState } from "../shared/ipc";
import type { TabManager } from "./tabs";

const require = createRequire(import.meta.url);
const WORKER_PATH = require.resolve("@oab/agent-core/worker");
/** Grace period after a cancel before the process is killed outright. */
const CANCEL_GRACE_MS = 2_000;

export interface AgentProcessOptions {
  debuggingPort: number;
  provider: string;
  apiKey: string;
  tabs: TabManager;
  onEvent(event: AgentEvent): void;
  onState(state: AgentState): void;
}

export class AgentProcess {
  private child: UtilityProcess | null = null;
  private port: MessagePortMain | null = null;
  private state: AgentState = "stopped";
  private nextPromptId = 1;
  private cancelTimer: NodeJS.Timeout | null = null;

  constructor(private readonly options: AgentProcessOptions) {
    options.tabs.onChange(() => this.pushTabs());
  }

  /** Starts the process if it is not running. Safe to call repeatedly. */
  start(): void {
    if (this.child) return;
    const { port1, port2 } = new MessageChannelMain();
    const child = utilityProcess.fork(WORKER_PATH, [], { stdio: "pipe", serviceName: "oab-agent" });
    child.stdout?.on("data", (d: Buffer) => process.stdout.write(`[agent] ${d}`));
    child.stderr?.on("data", (d: Buffer) => process.stderr.write(`[agent] ${d}`));
    child.on("exit", () => this.handleExit());
    port1.on("message", (event: Electron.MessageEvent) => this.handleMessage(event.data));
    port1.start();
    child.postMessage({ type: "init", debuggingPort: this.options.debuggingPort, provider: this.options.provider, apiKey: this.options.apiKey }, [port2]);
    this.child = child;
    this.port = port1;
    this.setState("idle");
  }

  prompt(text: string): void {
    if (!this.child || !this.port) this.start();
    this.pushTabs();
    this.setState("running");
    this.port!.postMessage({ type: "prompt", id: this.nextPromptId++, text });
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

  private handleMessage(message: unknown): void {
    const msg = message as { type: string; event?: AgentEvent };
    if (msg.type === "tabs.request") this.pushTabs();
    else if (msg.type === "event" && msg.event) {
      this.options.onEvent(msg.event);
      if (msg.event.kind === "done" || msg.event.kind === "error") {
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
    if (this.state === "running") this.options.onEvent({ kind: "error", id: null, message: "agent process stopped" });
    this.setState("stopped");
  }

  private setState(state: AgentState): void {
    this.state = state;
    this.options.onState(state);
  }
}
