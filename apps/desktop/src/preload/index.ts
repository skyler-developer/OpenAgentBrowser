// Preload: exposes the shell's tab and agent operations to the renderer through contextBridge.

import { contextBridge, ipcRenderer } from "electron";
import { IPC, type AgentApi, type AgentEvent, type AgentMode, type AgentState, type TabsApi } from "../shared/ipc";

const tabs: TabsApi = {
  list: () => ipcRenderer.invoke(IPC.TABS_LIST),
  create: () => ipcRenderer.invoke(IPC.TABS_CREATE),
  activate: (id) => ipcRenderer.invoke(IPC.TABS_ACTIVATE, id),
  close: (id) => ipcRenderer.invoke(IPC.TABS_CLOSE, id),
  navigate: (input) => ipcRenderer.invoke(IPC.TABS_NAVIGATE, input),
  back: () => ipcRenderer.invoke(IPC.TABS_BACK),
  forward: () => ipcRenderer.invoke(IPC.TABS_FORWARD),
  reload: () => ipcRenderer.invoke(IPC.TABS_RELOAD),
  onChanged(listener) {
    const handler = (_event: unknown, list: Parameters<typeof listener>[0]) => listener(list);
    ipcRenderer.on(IPC.TABS_CHANGED, handler);
    return () => ipcRenderer.removeListener(IPC.TABS_CHANGED, handler);
  },
};

const agent: AgentApi = {
  state: () => ipcRenderer.invoke(IPC.AGENT_STATE),
  mode: () => ipcRenderer.invoke(IPC.AGENT_MODE),
  setMode: (mode) => ipcRenderer.invoke(IPC.AGENT_SET_MODE, mode),
  prompt: (text) => ipcRenderer.invoke(IPC.AGENT_PROMPT, text),
  cancel: () => ipcRenderer.invoke(IPC.AGENT_CANCEL),
  onEvent(listener) {
    const handler = (_event: unknown, event: AgentEvent) => listener(event);
    ipcRenderer.on(IPC.AGENT_EVENT, handler);
    return () => ipcRenderer.removeListener(IPC.AGENT_EVENT, handler);
  },
  onState(listener) {
    const handler = (_event: unknown, state: AgentState) => listener(state);
    ipcRenderer.on(IPC.AGENT_STATE_CHANGED, handler);
    return () => ipcRenderer.removeListener(IPC.AGENT_STATE_CHANGED, handler);
  },
  onMode(listener) {
    const handler = (_event: unknown, mode: AgentMode) => listener(mode);
    ipcRenderer.on(IPC.AGENT_MODE_CHANGED, handler);
    return () => ipcRenderer.removeListener(IPC.AGENT_MODE_CHANGED, handler);
  },
  reveal: (path) => ipcRenderer.invoke(IPC.AGENT_REVEAL, path),
};

contextBridge.exposeInMainWorld("oab", { tabs, agent });
