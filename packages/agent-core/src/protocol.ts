// Messages between the shell (apps/desktop) and the agent utility process, over one MessagePort.
// Shapes only; the shell imports this file as types, never as code.

import type { TabInfo } from "@oab/browser-adapter";

/** chat: read-only (read pages, follow links, answer). local: everything, except terminal actions (ADR 0005/0006). */
export type AgentMode = "chat" | "local";

/** The terminal-action categories the local mode still hands back to the user. */
export type TerminalCategory = "login" | "password" | "payment" | "captcha" | "destructive-command";

export interface AgentInit {
  type: "init";
  /** Port of the shell's loopback remote debugging endpoint. */
  debuggingPort: number;
  provider: string;
  apiKey: string;
  /** Directory for deliverables; also the working directory of the local-mode file and bash tools. */
  workspaceDir: string;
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
  /** The mode this prompt runs under; fixed when the prompt is sent. */
  mode: AgentMode;
}

export interface AgentCancel {
  type: "cancel";
}

export type HostToAgent = AgentInit | AgentTabsUpdate | AgentPrompt | AgentCancel;

export type AgentEvent =
  | { kind: "tool"; phase: "start" | "end"; callId: string; tool: string; input?: string; isError?: boolean; durationMs?: number }
  | { kind: "message"; text: string }
  /** A terminal action was withheld: the user must finish it themselves before asking the agent to continue. */
  | { kind: "handoff"; callId: string; category: TerminalCategory; reason: string }
  /** A file was produced for the user. */
  | { kind: "file"; path: string }
  | { kind: "done"; id: number; text: string }
  /** The user stopped this task before it finished. */
  | { kind: "cancelled"; id: number }
  | { kind: "error"; id: number | null; message: string };

export type AgentToHost =
  | { type: "ready" }
  | { type: "tabs.request" }
  | { type: "event"; event: AgentEvent };
