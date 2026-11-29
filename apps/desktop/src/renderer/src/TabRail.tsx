import { useRef, useState } from "react";
import { LAYOUT } from "../../shared/ipc";
import type { TabSummary } from "../../shared/ipc";

// The vertical tab rail (matrix C1): favicon (spinner while loading), audio indicator,
// pinned tabs as a top block, right-click for Chrome's native tab menu, middle-click to close,
// drag to reorder. Collapse (Shift-Cmd-L) shrinks it to a favicon column.
export function TabRail({ tabs, collapsed }: { tabs: TabSummary[]; collapsed: boolean }) {
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<number | null>(null);
  const scroll = useRef<HTMLDivElement>(null);

  const width = collapsed ? LAYOUT.railCollapsedWidth : LAYOUT.railWidth;

  return (
    <nav className="rail" style={{ width }} data-collapsed={collapsed || undefined}>
      <div className="rail-scroll" ref={scroll}>
        {tabs.map((tab, index) => (
          <div
            key={tab.id}
            className={`rail-tab ${tab.active ? "active" : ""} ${tab.pinned ? "pinned" : ""} ${dropTarget === index && dragId !== tab.id ? "drop-before" : ""}`}
            title={tab.title || tab.url}
            onClick={() => void window.oab.tabs.activate(tab.id)}
            onAuxClick={(event) => {
              // Middle click closes the tab, as in Chrome.
              if (event.button === 1) {
                event.preventDefault();
                void window.oab.tabs.close(tab.id);
              }
            }}
            onContextMenu={(event) => {
              // The native menu lives in the main process (it needs Menu.popup).
              event.preventDefault();
              void window.oab.shell.popupTabMenu(tab.id);
            }}
            draggable={!tab.pinned}
            onDragStart={(event) => {
              setDragId(tab.id);
              event.dataTransfer.effectAllowed = "move";
              event.dataTransfer.setData("text/plain", tab.id);
            }}
            onDragOver={(event) => {
              if (dragId && dragId !== tab.id) {
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
                setDropTarget(index);
              }
            }}
            onDragEnd={() => {
              setDragId(null);
              setDropTarget(null);
            }}
            onDrop={(event) => {
              event.preventDefault();
              if (dragId) void window.oab.tabs.moveTab(dragId, index);
              setDragId(null);
              setDropTarget(null);
            }}
          >
            {tab.loading ? (
              <span className="spinner" aria-label="Loading" />
            ) : tab.favicon ? (
              <img className="favicon" src={tab.favicon} alt="" draggable={false} />
            ) : (
              <span className="favicon fallback" aria-hidden>◌</span>
            )}
            {!tab.pinned && !collapsed && (
              <>
                <span className="title">{tabLabel(tab)}</span>
                {tab.audible || tab.muted ? (
                  <span className={`audio ${tab.muted ? "muted" : ""}`} aria-hidden>
                    {tab.muted ? "🔇" : "🔊"}
                  </span>
                ) : null}
                <button
                  className="close"
                  aria-label="Close tab"
                  onClick={(event) => {
                    event.stopPropagation();
                    void window.oab.tabs.close(tab.id);
                  }}
                >
                  ×
                </button>
              </>
            )}
          </div>
        ))}
      </div>
      {!collapsed && (
        <button className="new" aria-label="New tab" onClick={() => void window.oab.tabs.create()}>
          +
        </button>
      )}
      {collapsed && (
        <button className="new icon-only" aria-label="New tab" onClick={() => void window.oab.tabs.create()}>
          +
        </button>
      )}
    </nav>
  );
}

/** The in-shell new-tab page has no document title; Chrome labels its tab "New Tab". */
function tabLabel(tab: TabSummary): string {
  if (tab.url === "about:blank" || tab.url === "") return "新标签页";
  return tab.title || tab.url;
}
