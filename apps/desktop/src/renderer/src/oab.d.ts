import type { TabsApi, AgentApi, BookmarksApi, BrowserHistoryApi, DownloadsApi, HistoryApi, OmniboxApi, PermissionsApi, SettingsApi, ShellApi } from "../../shared/ipc";

declare global {
  interface Window {
    oab: {
      tabs: TabsApi;
      omnibox: OmniboxApi;
      agent: AgentApi;
      history: HistoryApi;
      browserHistory: BrowserHistoryApi;
      bookmarks: BookmarksApi;
      downloads: DownloadsApi;
      permissions: PermissionsApi;
      settings: SettingsApi;
      shell: ShellApi;
    };
  }
}

export {};
