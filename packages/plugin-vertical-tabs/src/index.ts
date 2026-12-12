import type { ProductUiPlugin } from "@pibrowser/plugin-sdk";
import { TabRail } from "./TabRail.js";

export const verticalTabsPlugin = {
  id: "pibrowser.vertical-tabs",
  ui: [{ region: "window.verticalTabs", View: TabRail }],
} satisfies ProductUiPlugin;
