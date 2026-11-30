import type { ProductUiPlugin } from "../../product-plugin-host/contracts";
import { TabRail } from "./TabRail";

export const verticalTabsPlugin = {
  id: "oab.vertical-tabs",
  ui: [{ region: "window.verticalTabs", View: TabRail }],
} satisfies ProductUiPlugin;
