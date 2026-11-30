import type { ProductUiPlugin } from "../../product-plugin-host/contracts";
import { TopTabs } from "./TabStrip";

export const topTabsPlugin = {
  id: "oab.top-tabs",
  ui: [{ region: "window.topTabs", View: TopTabs }],
} satisfies ProductUiPlugin;
