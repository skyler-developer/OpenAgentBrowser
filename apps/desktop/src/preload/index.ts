// Preload: exposes the shell's tab operations to the renderer through contextBridge.

import { contextBridge, ipcRenderer } from "electron";
import { IPC, type TabsApi } from "../shared/ipc";

const tabs: TabsApi = {
  list: () => ipcRenderer.invoke(IPC.TABS_LIST),
  create: () => ipcRenderer.invoke(IPC.TABS_CREATE),
  activate: (id) => ipcRenderer.invoke(IPC.TABS_ACTIVATE, id),
  close: (id) => ipcRenderer.invoke(IPC.TABS_CLOSE, id),
  onChanged(listener) {
    const handler = (_event: unknown, list: Parameters<typeof listener>[0]) => listener(list);
    ipcRenderer.on(IPC.TABS_CHANGED, handler);
    return () => ipcRenderer.removeListener(IPC.TABS_CHANGED, handler);
  },
};

contextBridge.exposeInMainWorld("oab", { tabs });
