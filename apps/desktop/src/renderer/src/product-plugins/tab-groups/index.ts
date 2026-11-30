import type { ProductUiPlugin } from "../../product-plugin-host/contracts";
import { GroupedTabs } from "./GroupedTabs";

export const tabGroupsPlugin = {
  id: "oab.tab-groups",
  optional: { label: "标签页分组", description: "使用分组视图替换横向和竖向标签栏" },
  ui: [
    { region: "window.topTabs", View: GroupedTabs },
    { region: "window.verticalTabs", View: GroupedTabs },
  ],
} satisfies ProductUiPlugin;
