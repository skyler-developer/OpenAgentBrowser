/** Display-only snapshot of one tab in the current window, in canonical tab order. */
export interface ProductTab {
  readonly id: string;
  readonly url: string;
  readonly title: string;
  readonly active: boolean;
  readonly pinned: boolean;
  readonly loading: boolean;
  readonly favicon: string | null;
  readonly audible: boolean;
  readonly muted: boolean;
}

/** Capabilities injected by the host into trusted product UI providers. */
export interface ProductTabs {
  readonly items: readonly ProductTab[];
  create(): Promise<ProductTab>;
  activate(id: string): Promise<void>;
  close(id: string): Promise<void>;
  move(id: string, toIndex: number): Promise<void>;
  /** Opens the host tab menu with optional bounded provider items after New Tab to the Right.
   * Resolves the selected provider item id, or null for dismissal and host-owned actions. */
  openContextMenu(id: string, items?: readonly ProductMenuItem[]): Promise<string | null>;
  /** Shows a bounded native menu in window coordinates and returns the chosen item id. */
  openMenu(request: ProductMenuRequest): Promise<string | null>;
}

export interface ProductMenuRequest {
  readonly x: number;
  readonly y: number;
  readonly items: readonly ProductMenuItem[];
}

export type ProductMenuItem = {
  readonly id: string;
  readonly label: string;
  readonly enabled?: boolean;
  readonly checked?: boolean;
  readonly kind?: "checkbox" | "radio";
  readonly submenu?: readonly ProductMenuItem[];
} | {
  readonly type: "separator";
};
