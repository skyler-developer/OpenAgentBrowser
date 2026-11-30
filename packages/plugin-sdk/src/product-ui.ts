import type { ComponentType } from "react";
import type { ProductTabs } from "./tabs.js";

interface TabViewProps {
  tabs: ProductTabs;
}

export interface ProductUiRegions {
  "window.topTabs": TabViewProps & { orientation: "horizontal" };
  "window.verticalTabs": TabViewProps & { orientation: "vertical"; collapsed: boolean };
}

export type Region = keyof ProductUiRegions;

type ProductUiContribution = {
  [K in Region]: { region: K; View: ComponentType<ProductUiRegions[K]> };
}[Region];

export interface ProductUiPlugin {
  id: string;
  /** Optional providers can replace the default providers for their regions. */
  optional?: { label: string; description: string };
  ui: readonly ProductUiContribution[];
}
