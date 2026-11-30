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
  openContextMenu(id: string): Promise<void>;
}
