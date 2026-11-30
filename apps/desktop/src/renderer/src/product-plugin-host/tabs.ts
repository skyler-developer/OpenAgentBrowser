import type { ProductTabs } from "./contracts";

/** Adapt the shell bridge without passing it to the plugin. App owns the window snapshot. */
export function bindProductTabs(items: ProductTabs["items"]): ProductTabs {
  return {
    items,
    create: () => window.oab.tabs.create(),
    activate: (id) => window.oab.tabs.activate(id),
    close: (id) => window.oab.tabs.close(id),
    move: (id, toIndex) => window.oab.tabs.moveTab(id, toIndex),
    openContextMenu: (id) => window.oab.shell.popupTabMenu(id),
  };
}
