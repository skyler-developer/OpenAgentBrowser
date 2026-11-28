// Messages between the shell (apps/desktop) and the agent utility process, over one MessagePort.
// Shapes only; the shell imports this file as types, never as code.

import type { TabInfo } from "@oab/browser-adapter";

export interface AgentInit {
  type: "init";
  /** Port of the shell's loopback remote debugging endpoint. */
  debuggingPort: number;
  provider: string;
  apiKey: string;
}

export interface AgentTabsUpdate {
  type: "tabs";
  tabs: readonly TabInfo[];
  activeTabId: string | null;
}

export interface AgentPrompt {
  type: "prompt";
  id: number;
  text: string;
}

export interface AgentCancel {
  type: "cancel";
}

export type HostToAgent = AgentInit | AgentTabsUpdate | AgentPrompt | AgentCancel;

export type AgentEvent =
  | { kind: "tool"; phase: "start" | "end"; callId: string; tool: string; input?: string; isError?: boolean; durationMs?: number }
  | { kind: "message"; text: string }
  | { kind: "done"; id: number; text: string }
  | { kind: "error"; id: number | null; message: string };

export type AgentToHost =
  | { type: "ready" }
  | { type: "tabs.request" }
  | { type: "event"; event: AgentEvent };
