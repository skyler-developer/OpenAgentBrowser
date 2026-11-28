// Shapes shared by the main process, the preload and the renderer (the shell's own IPC).
// Agent event shapes come from the agent package as types only.

import type { AgentEvent, AgentMode, AgentSettings, ModelProviderSettings } from "@oab/agent-core";

export type { AgentEvent, AgentMode, ModelProviderSettings };

export interface TabSummary {
  id: string;
  url: string;
  title: string;
  active: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
}

export type AgentState = "stopped" | "idle" | "running";

export interface TabsApi {
  list(): Promise<TabSummary[]>;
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
  /** Sends a task. With `resume`, continues the conversation stored in that session file. */
  prompt(text: string, resume?: string): Promise<void>;
  /** Starts a fresh conversation; the next prompt does not see earlier messages. */
  reset(): Promise<void>;
  cancel(): Promise<void>;
  onEvent(listener: (event: AgentEvent) => void): () => void;
  onState(listener: (state: AgentState) => void): () => void;
  onMode(listener: (mode: AgentMode) => void): () => void;
  /** Reveals a produced file in the system file manager. */
  reveal(path: string): Promise<void>;
}

export type TaskOutcome = "done" | "cancelled" | "failed";

export interface TaskMeta {
  id: string;
  startedAt: string;
  text: string;
  mode: AgentMode;
  outcome?: TaskOutcome;
  endedAt?: string;
  sessionFile?: string;
}

export interface TaskDetail extends TaskMeta {
  events: AgentEvent[];
}

export interface HistoryApi {
  list(): Promise<TaskMeta[]>;
  get(id: string): Promise<TaskDetail | null>;
}

/** Settings as the page sees them; the key is handled separately and never sent back in full. */
export interface AppSettingsView {
  provider: ModelProviderSettings;
  defaultMode: AgentMode;
  workspaceDir: string;
  blockedSites: string[];
  /** Whether a key is stored (never the key itself). */
  hasApiKey: boolean;
  /** Whether the OS keychain is available to store the key encrypted. */
  keyStorageAvailable: boolean;
}

export interface SettingsApi {
  get(): Promise<AppSettingsView>;
  save(settings: Omit<AppSettingsView, "hasApiKey" | "keyStorageAvailable">): Promise<void>;
  setApiKey(key: string): Promise<{ stored: boolean }>;
  clearBrowsingData(): Promise<void>;
  pickDirectory(): Promise<string | null>;
}

export interface ShellApi {
  /** Hides or shows the page views (the settings page covers the page area). */
  setPageHidden(hidden: boolean): Promise<void>;
  newTemporaryWindow(): Promise<void>;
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
  AGENT_RESET: "agent:reset",
  AGENT_CANCEL: "agent:cancel",
  AGENT_EVENT: "agent:event",
  AGENT_STATE_CHANGED: "agent:state-changed",
  AGENT_MODE_CHANGED: "agent:mode-changed",
  AGENT_REVEAL: "agent:reveal",
  HISTORY_LIST: "history:list",
  HISTORY_GET: "history:get",
  SETTINGS_GET: "settings:get",
  SETTINGS_SAVE: "settings:save",
  SETTINGS_SET_KEY: "settings:set-key",
  SETTINGS_CLEAR_DATA: "settings:clear-data",
  SETTINGS_PICK_DIR: "settings:pick-dir",
  SHELL_SET_PAGE_HIDDEN: "shell:set-page-hidden",
  SHELL_NEW_TEMP_WINDOW: "shell:new-temp-window",
} as const;

export type { AgentSettings };
