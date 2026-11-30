import type { ComponentType } from "react";
import type { TabSummary } from "../../../shared/ipc";
/** Window-scoped capabilities injected into bundled views, not into installed plugins. */
export interface ProductTabs {
  readonly items: readonly Readonly<TabSummary>[];
  create(): Promise<TabSummary>;
  activate(id: string): Promise<void>;
  close(id: string): Promise<void>;
  move(id: string, toIndex: number): Promise<void>;
  openContextMenu(id: string): Promise<void>;
}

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
  /** Omitted for the default providers. Optional providers can replace their regions. */
  optional?: { label: string; description: string };
  ui: readonly ProductUiContribution[];
}
