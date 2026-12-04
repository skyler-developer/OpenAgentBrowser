// Messages between the shell (apps/desktop) and the agent utility process, over one MessagePort.
// Shapes only; the shell imports this file as types, never as code.

import type { TabInfo } from "@oab/browser-adapter";

/** chat: read-only (read pages, follow links, answer). local: everything, except terminal actions (ADR 0005/0006). */
export type AgentMode = "chat" | "local";

/** The terminal-action categories the local mode still hands back to the user. */
export type TerminalCategory = "login" | "password" | "payment" | "captcha" | "destructive-command";

export interface ModelProviderSettings {
  /** Provider id; a built-in pi provider (e.g. "deepseek") or a custom one with `baseUrl`. */
  id: string;
  name: string;
  /** Set for an OpenAI-compatible endpoint that is not built in. */
  baseUrl?: string;
  /** API family for a custom provider, e.g. "openai-completions". Defaults to openai-completions. */
  api?: string;
  /** Model id sent to the provider. */
  model: string;
}

/** Everything the agent needs from the shell's settings. Sent on init and whenever settings change. */
export interface AgentSettings {
  provider: ModelProviderSettings;
  apiKey: string;
  /** Directory for deliverables; also the working directory of the local-mode file and bash tools. */
  workspaceDir: string;
  /** Domains the agent may not touch (navigation and tool calls), matched by suffix. */
  blockedSites: string[];
}

export interface AgentInit {
  type: "init";
  /** Port of the shell's loopback remote debugging endpoint. */
  debuggingPort: number;
  settings: AgentSettings;
  /** Directory for pi's own state and for conversation files (persisted across launches). */
  agentDir: string;
  /** The shell window's network log directory, one sub-directory per tab (ADR 0008). */
  networkDir: string;
}

export interface AgentSettingsUpdate {
  type: "settings";
  settings: AgentSettings;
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
  /** Conversation file to continue (from the task history). Omit to continue the current conversation. */
  resume?: string;
}

export interface AgentReset {
  type: "reset";
}

export interface AgentCancel {
  type: "cancel";
}

export type HostToAgent = AgentInit | AgentSettingsUpdate | AgentTabsUpdate | AgentPrompt | AgentReset | AgentCancel;

export type AgentEvent =
  | { kind: "tool"; phase: "start" | "end"; callId: string; tool: string; input?: string; /** Tool result summary, end events only (A3 detail). */ output?: string; isError?: boolean; durationMs?: number }
  | { kind: "message"; text: string }
  /** Assistant reply text as it streams; transient (never persisted) and superseded by the final `message`. */
  | { kind: "text_delta"; delta: string }
  /** A terminal action was withheld: the user must finish it themselves before asking the agent to continue. */
  | { kind: "handoff"; callId: string; category: TerminalCategory; reason: string }
  /** A site in the user's blocklist was refused. */
  | { kind: "blocked"; callId: string; host: string }
  /** A file was produced for the user. */
  | { kind: "file"; path: string }
  /** Token usage of one assistant turn, for the panel's usage badge (A4). */
  | { kind: "usage"; input: number; output: number; cacheRead: number; cacheWrite: number }
  /** The conversation file this task runs in, so the task record can point back to it. */
  | { kind: "session"; sessionFile: string; mode: AgentMode }
  | { kind: "done"; id: number; text: string; sessionFile: string }
  /** The user stopped this task before it finished. */
  | { kind: "cancelled"; id: number; sessionFile: string }
  | { kind: "error"; id: number | null; message: string };

export type AgentToHost =
  | { type: "ready" }
  | { type: "tabs.request" }
  | { type: "event"; event: AgentEvent };
