// Shapes shared by the main process, the preload and the renderer (the shell's own IPC).

export interface TabSummary {
  id: string;
  url: string;
  title: string;
  active: boolean;
}

export interface TabsApi {
  list(): Promise<TabSummary[]>;
  create(): Promise<TabSummary>;
  activate(id: string): Promise<void>;
  close(id: string): Promise<void>;
  /** Subscribes to the full tab list on every change. Returns an unsubscribe function. */
  onChanged(listener: (tabs: TabSummary[]) => void): () => void;
}

export const IPC = {
  TABS_LIST: "tabs:list",
  TABS_CREATE: "tabs:create",
  TABS_ACTIVATE: "tabs:activate",
  TABS_CLOSE: "tabs:close",
  TABS_CHANGED: "tabs:changed",
} as const;
