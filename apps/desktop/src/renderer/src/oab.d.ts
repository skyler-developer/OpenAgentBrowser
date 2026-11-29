import type { TabsApi, AgentApi, HistoryApi, OmniboxApi, SettingsApi, ShellApi } from "../../shared/ipc";

declare global {
  interface Window {
    oab: { tabs: TabsApi; omnibox: OmniboxApi; agent: AgentApi; history: HistoryApi; settings: SettingsApi; shell: ShellApi };
  }
}

export {};
