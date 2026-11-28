import type { TabsApi } from "../../shared/ipc";
import type { AgentApi } from "../../shared/ipc";

declare global {
  interface Window {
    oab: { tabs: TabsApi; agent: AgentApi };
  }
}

export {};
