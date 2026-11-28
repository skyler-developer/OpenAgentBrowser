import type { TabsApi } from "../../shared/ipc";

declare global {
  interface Window {
    oab: { tabs: TabsApi };
  }
}

export {};
