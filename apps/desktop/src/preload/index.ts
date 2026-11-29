// Preload: exposes the shell's operations to the renderer through contextBridge.

import { contextBridge, ipcRenderer } from "electron";
import { IPC, type AgentApi, type AgentEvent, type AgentMode, type AgentState, type HistoryApi, type OmniboxApi, type SettingsApi, type ShellApi, type TabsApi } from "../shared/ipc";

function on<T>(channel: string, listener: (value: T) => void): () => void {
  const handler = (_event: unknown, value: T) => listener(value);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

const tabs: TabsApi = {
  list: () => ipcRenderer.invoke(IPC.TABS_LIST),
  create: () => ipcRenderer.invoke(IPC.TABS_CREATE),
  activate: (id) => ipcRenderer.invoke(IPC.TABS_ACTIVATE, id),
  close: (id) => ipcRenderer.invoke(IPC.TABS_CLOSE, id),
  navigate: (input) => ipcRenderer.invoke(IPC.TABS_NAVIGATE, input),
  back: () => ipcRenderer.invoke(IPC.TABS_BACK),
  forward: () => ipcRenderer.invoke(IPC.TABS_FORWARD),
  reload: () => ipcRenderer.invoke(IPC.TABS_RELOAD),
  reopenClosedTab: () => ipcRenderer.invoke(IPC.TABS_REOPEN_CLOSED),
  duplicate: (id) => ipcRenderer.invoke(IPC.TABS_DUPLICATE, id),
  moveTab: (id, toIndex) => ipcRenderer.invoke(IPC.TABS_MOVE, id, toIndex),
  togglePin: (id) => ipcRenderer.invoke(IPC.TABS_TOGGLE_PIN, id),
  toggleMuteSite: (id) => ipcRenderer.invoke(IPC.TABS_TOGGLE_MUTE_SITE, id),
  closeOthers: (id) => ipcRenderer.invoke(IPC.TABS_CLOSE_OTHERS, id),
  closeTabsBelow: (id) => ipcRenderer.invoke(IPC.TABS_CLOSE_BELOW, id),
  zoomIn: () => ipcRenderer.invoke(IPC.TABS_ZOOM_IN),
  zoomOut: () => ipcRenderer.invoke(IPC.TABS_ZOOM_OUT),
  zoomReset: () => ipcRenderer.invoke(IPC.TABS_ZOOM_RESET),
  onChanged: (listener) => on(IPC.TABS_CHANGED, listener),
};

const omnibox: OmniboxApi = {
  suggest: (query) => ipcRenderer.invoke(IPC.OMNIBOX_SUGGEST, query),
  searchSuggest: (query) => ipcRenderer.invoke(IPC.OMNIBOX_SEARCH_SUGGEST, query),
  removeHistory: (id) => ipcRenderer.invoke(IPC.OMNIBOX_REMOVE_HISTORY, id),
};

const agent: AgentApi = {
  state: () => ipcRenderer.invoke(IPC.AGENT_STATE),
  mode: () => ipcRenderer.invoke(IPC.AGENT_MODE),
  setMode: (mode) => ipcRenderer.invoke(IPC.AGENT_SET_MODE, mode),
  prompt: (text, resume) => ipcRenderer.invoke(IPC.AGENT_PROMPT, text, resume),
  reset: () => ipcRenderer.invoke(IPC.AGENT_RESET),
  cancel: () => ipcRenderer.invoke(IPC.AGENT_CANCEL),
  onEvent: (listener) => on<AgentEvent>(IPC.AGENT_EVENT, listener),
  onState: (listener) => on<AgentState>(IPC.AGENT_STATE_CHANGED, listener),
  onMode: (listener) => on<AgentMode>(IPC.AGENT_MODE_CHANGED, listener),
  reveal: (path) => ipcRenderer.invoke(IPC.AGENT_REVEAL, path),
};

const history: HistoryApi = {
  list: () => ipcRenderer.invoke(IPC.HISTORY_LIST),
  get: (id) => ipcRenderer.invoke(IPC.HISTORY_GET, id),
};

const settings: SettingsApi = {
  get: () => ipcRenderer.invoke(IPC.SETTINGS_GET),
  save: (next) => ipcRenderer.invoke(IPC.SETTINGS_SAVE, next),
  setApiKey: (key) => ipcRenderer.invoke(IPC.SETTINGS_SET_KEY, key),
  clearBrowsingData: () => ipcRenderer.invoke(IPC.SETTINGS_CLEAR_DATA),
  pickDirectory: () => ipcRenderer.invoke(IPC.SETTINGS_PICK_DIR),
};

const shell: ShellApi = {
  setPageHidden: (hidden) => ipcRenderer.invoke(IPC.SHELL_SET_PAGE_HIDDEN, hidden),
  newTemporaryWindow: () => ipcRenderer.invoke(IPC.SHELL_NEW_TEMP_WINDOW),
  popupTabMenu: (id) => ipcRenderer.invoke(IPC.SHELL_POPUP_TAB_MENU, id),
  layout: () => ipcRenderer.invoke(IPC.SHELL_GET_LAYOUT),
  setRailCollapsed: (collapsed) => ipcRenderer.invoke(IPC.SHELL_SET_RAIL_COLLAPSED, collapsed),
  onLayoutChanged: (listener) => on(IPC.SHELL_LAYOUT_CHANGED, listener),
  onFocusAddressBar: (listener) => on(IPC.SHELL_FOCUS_ADDRESS_BAR, listener),
  popupOmniboxMenu: () => ipcRenderer.invoke(IPC.SHELL_POPUP_OMNIBOX_MENU),
  popupReloadMenu: () => ipcRenderer.invoke(IPC.SHELL_POPUP_RELOAD_MENU),
};

contextBridge.exposeInMainWorld("oab", { tabs, omnibox, agent, history, settings, shell });
