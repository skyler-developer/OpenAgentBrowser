import type { TabsApi, AgentApi, HistoryApi, SettingsApi, ShellApi } from "../../shared/ipc";

declare global {
  interface Window {
    oab: { tabs: TabsApi; agent: AgentApi; history: HistoryApi; settings: SettingsApi; shell: ShellApi };
  }
}

export {};
