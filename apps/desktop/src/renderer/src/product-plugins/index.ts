import type { ProductUiPlugin } from "@oab/plugin-sdk";
import { tabGroupsPlugin } from "@oab/plugin-tab-groups";
import { topTabsPlugin } from "@oab/plugin-top-tabs";
import { verticalTabsPlugin } from "@oab/plugin-vertical-tabs";
import "@oab/plugin-tab-groups/styles.css";
import "@oab/plugin-top-tabs/styles.css";
import "@oab/plugin-vertical-tabs/styles.css";

/** Explicit allowlist of OAB-bundled plugins; installed plugins do not enter this registry. */
export const productPlugins: readonly ProductUiPlugin[] = [topTabsPlugin, verticalTabsPlugin, tabGroupsPlugin];
