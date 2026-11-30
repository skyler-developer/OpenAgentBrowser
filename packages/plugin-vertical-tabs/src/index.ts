import type { ProductUiPlugin } from "@oab/plugin-sdk";
import { TabRail } from "./TabRail.js";

export const verticalTabsPlugin = {
  id: "oab.vertical-tabs",
  ui: [{ region: "window.verticalTabs", View: TabRail }],
} satisfies ProductUiPlugin;
