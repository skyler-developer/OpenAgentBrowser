import type { ProductUiPlugin } from "../product-plugin-host/contracts";
import { tabGroupsPlugin } from "./tab-groups";
import { topTabsPlugin } from "./top-tabs";
import { verticalTabsPlugin } from "./vertical-tabs";

/** Explicit allowlist of OAB-bundled plugins; installed plugins do not enter this registry. */
export const productPlugins: readonly ProductUiPlugin[] = [topTabsPlugin, verticalTabsPlugin, tabGroupsPlugin];
