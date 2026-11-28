// Shapes shared by the main process, the preload and the renderer (the shell's own IPC).
// Agent event shapes come from the agent package as types only.

import type { AgentEvent, AgentMode } from "@oab/agent-core";

export type { AgentEvent, AgentMode };

export interface TabSummary {
  id: string;
  url: string;
  title: string;
  active: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
}

export type AgentState = "stopped" | "idle" | "running";

export interface TabsApi {  list(): Promise<TabSummary[]>;
  create(): Promise<TabSummary>;
  activate(id: string): Promise<void>;
  close(id: string): Promise<void>;
  /** Navigates the active tab; the input may be a URL or a search term. */
  navigate(input: string): Promise<void>;
  back(): Promise<void>;
  forward(): Promise<void>;
  reload(): Promise<void>;
  /** Subscribes to the full tab list on every change. Returns an unsubscribe function. */
  onChanged(listener: (tabs: TabSummary[]) => void): () => void;
}

export interface AgentApi {
  state(): Promise<AgentState>;
  mode(): Promise<AgentMode>;
  setMode(mode: AgentMode): Promise<void>;
  prompt(text: string): Promise<void>;
  cancel(): Promise<void>;
  onEvent(listener: (event: AgentEvent) => void): () => void;
  onState(listener: (state: AgentState) => void): () => void;
  onMode(listener: (mode: AgentMode) => void): () => void;
  /** Reveals a produced file in the system file manager. */
  reveal(path: string): Promise<void>;
}

export const IPC = {
  TABS_LIST: "tabs:list",
  TABS_CREATE: "tabs:create",
  TABS_ACTIVATE: "tabs:activate",
  TABS_CLOSE: "tabs:close",
  TABS_NAVIGATE: "tabs:navigate",
  TABS_BACK: "tabs:back",
  TABS_FORWARD: "tabs:forward",
  TABS_RELOAD: "tabs:reload",
  TABS_CHANGED: "tabs:changed",
  AGENT_STATE: "agent:state",
  AGENT_MODE: "agent:mode",
  AGENT_SET_MODE: "agent:set-mode",
  AGENT_PROMPT: "agent:prompt",
  AGENT_CANCEL: "agent:cancel",
  AGENT_EVENT: "agent:event",
  AGENT_STATE_CHANGED: "agent:state-changed",
  AGENT_MODE_CHANGED: "agent:mode-changed",
  AGENT_REVEAL: "agent:reveal",
} as const;
