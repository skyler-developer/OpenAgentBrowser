import type { ProductUiPlugin } from "@pibrowser/plugin-sdk";
import { GroupedTabs } from "./GroupedTabs.js";

export const tabGroupsPlugin = {
  id: "pibrowser.tab-groups",
  optional: { label: "标签页分组", description: "使用分组视图替换横向和竖向标签栏" },
  ui: [
    { region: "window.topTabs", View: GroupedTabs },
    { region: "window.verticalTabs", View: GroupedTabs },
  ],
} satisfies ProductUiPlugin;
