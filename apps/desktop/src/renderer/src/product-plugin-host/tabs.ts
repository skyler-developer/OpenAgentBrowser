import type { ProductTab, ProductTabs } from "@oab/plugin-sdk";
import type { TabSummary } from "../../../shared/ipc";

function toProductTab({ id, url, title, active, pinned, loading, favicon, audible, muted }: TabSummary): ProductTab {
  return { id, url, title, active, pinned, loading, favicon, audible, muted };
}

/** Adapt the shell bridge without passing it to the plugin. App owns the window snapshot. */
export function bindProductTabs(items: readonly TabSummary[]): ProductTabs {
  return {
    items: items.map(toProductTab),
    create: () => window.oab.tabs.create().then(toProductTab),
    activate: (id) => window.oab.tabs.activate(id),
    close: (id) => window.oab.tabs.close(id),
    move: (id, toIndex) => window.oab.tabs.moveTab(id, toIndex),
    openContextMenu: (id, items) => window.oab.shell.popupTabMenu(id, items),
    openMenu: (request) => window.oab.shell.popupProductMenu(request),
  };
}
