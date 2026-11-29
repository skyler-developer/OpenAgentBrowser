import { useState } from "react";
import type { TabSummary } from "../../shared/ipc";

// The horizontal tab strip (Chrome's default placement, and what Tabbit shows): favicon or
// loading spinner, title, audio indicator and close button per tab; pinned tabs collapse to
// favicon width; drag to reorder; middle-click closes; right-click opens the native tab menu;
// trailing "+" opens a new tab. The strip itself is a window drag region, the tabs are not.
export function TabStrip({ tabs }: { tabs: TabSummary[] }) {
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<number | null>(null);

  return (
    <header className="tabstrip" aria-label="标签页">
      {tabs.map((tab, index) => (
        <div
          key={tab.id}
          className={`strip-tab ${tab.active ? "active" : ""} ${tab.pinned ? "pinned" : ""} ${dropTarget === index && dragId !== tab.id ? "drop-before" : ""}`}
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
              // Right half of a tab means "insert after it"; left half "before it".
              const rect = event.currentTarget.getBoundingClientRect();
              setDropTarget(event.clientX > rect.left + rect.width / 2 ? index + 1 : index);
            }
          }}
          onDragEnd={() => {
            setDragId(null);
            setDropTarget(null);
          }}
          onDrop={(event) => {
            event.preventDefault();
            if (dragId && dropTarget !== null) void window.oab.tabs.moveTab(dragId, dropTarget);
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
          {!tab.pinned && (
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
      <button className="tab-new" aria-label="New tab" title="新标签页（⌘T）" onClick={() => void window.oab.tabs.create()}>
        +
      </button>
    </header>
  );
}

/** The in-shell new-tab page has no document title; Chrome labels its tab "New Tab". */
function tabLabel(tab: TabSummary): string {
  if (tab.url === "about:blank" || tab.url === "") return "新标签页";
  return tab.title || tab.url;
}
