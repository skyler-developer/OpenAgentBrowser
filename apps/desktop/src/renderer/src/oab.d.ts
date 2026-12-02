import type { TabsApi, AgentApi, BookmarksApi, BrowserHistoryApi, ChromeExtensionsApi, DownloadsApi, HistoryApi, OmniboxApi, PermissionsApi, SettingsApi, ShellApi } from "../../shared/ipc";

import type { PluginsApi } from "../../shared/plugins";

declare global {
  interface Window {
    oabSiteInfo?: { close(focusAddress?: boolean): void };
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
      plugins: PluginsApi;
      chromeExtensions: ChromeExtensionsApi;
    };
  }
}

export {};
