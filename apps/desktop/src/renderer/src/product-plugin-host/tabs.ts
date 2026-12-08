import type { ProductTab, ProductTabs } from "@oab/plugin-sdk";
import type { TabSummary } from "../../../shared/ipc";

function toProductTab({ id, url, title, active, pinned, loading, favicon, audible, muted, taskRole }: TabSummary): ProductTab {
  return { id, url, title, active, pinned, loading, favicon, audible, muted, ...(taskRole ? { taskRole } : {}) };
}

/** Adapt the shell bridge without passing it to the plugin. App owns the window snapshot. */
export function bindProductTabs(items: readonly TabSummary[]): ProductTabs {
  return {
    items: items.map(toProductTab),
    // A dropped address may be a search term, so it goes through the omnibox's resolution.
    create: async (url) => {
      if (!url) return window.oab.tabs.create().then(toProductTab);
      const opened = await window.oab.tabs.navigate(url, "new-tab");
      return opened ? toProductTab(opened) : window.oab.tabs.create().then(toProductTab);
    },
    dragEnd: (id, x, y) => window.oab.tabs.dragEnd(id, x, y),
    activate: (id) => window.oab.tabs.activate(id),
    close: (id) => window.oab.tabs.close(id),
    move: (id, toIndex) => window.oab.tabs.moveTab(id, toIndex),
    openContextMenu: (id, items) => window.oab.shell.popupTabMenu(id, items),
    openMenu: (request) => window.oab.shell.popupProductMenu(request),
  };
}
