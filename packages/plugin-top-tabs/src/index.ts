import type { ProductUiPlugin } from "@pibrowser/plugin-sdk";
import { TopTabs } from "./TabStrip.js";

export const topTabsPlugin = {
  id: "pibrowser.top-tabs",
  ui: [{ region: "window.topTabs", View: TopTabs }],
} satisfies ProductUiPlugin;
