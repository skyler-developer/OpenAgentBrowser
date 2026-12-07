import type { TabsApi, AgentApi, AuthApi, BookmarksApi, BrowserHistoryApi, ChromeExtensionsApi, DownloadsApi, HistoryApi, OmniboxApi, OmniboxPopupApi, PermissionsApi, ProjectsApi, SettingsApi, ShellApi, StatusBubbleApi } from "../../shared/ipc";

import type { PluginsApi } from "../../shared/plugins";

declare global {
  interface Window {
    oabSiteInfo?: { close(focusAddress?: boolean): void };
    oabOmniboxPopup?: OmniboxPopupApi;
    oabStatusBubble?: StatusBubbleApi;
    oab: {
      tabs: TabsApi;
      omnibox: OmniboxApi;
      agent: AgentApi;
      history: HistoryApi;
      browserHistory: BrowserHistoryApi;
      bookmarks: BookmarksApi;
      downloads: DownloadsApi;
      permissions: PermissionsApi;
      auth: AuthApi;
      settings: SettingsApi;
      projects: ProjectsApi;
      shell: ShellApi;
      plugins: PluginsApi;
      chromeExtensions: ChromeExtensionsApi;
    };
  }
}

export {};
