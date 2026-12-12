import type { ProductUiPlugin } from "@pibrowser/plugin-sdk";
import { tabGroupsPlugin } from "@pibrowser/plugin-tab-groups";
import { topTabsPlugin } from "@pibrowser/plugin-top-tabs";
import { verticalTabsPlugin } from "@pibrowser/plugin-vertical-tabs";
import "@pibrowser/plugin-tab-groups/styles.css";
import "@pibrowser/plugin-top-tabs/styles.css";
import "@pibrowser/plugin-vertical-tabs/styles.css";

/** Explicit allowlist of PI 浏览器-bundled plugins; installed plugins do not enter this registry. */
export const productPlugins: readonly ProductUiPlugin[] = [topTabsPlugin, verticalTabsPlugin, tabGroupsPlugin];
