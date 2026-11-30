import type { ProductUiPlugin } from "@oab/plugin-sdk";
import { TopTabs } from "./TabStrip.js";

export const topTabsPlugin = {
  id: "oab.top-tabs",
  ui: [{ region: "window.topTabs", View: TopTabs }],
} satisfies ProductUiPlugin;
