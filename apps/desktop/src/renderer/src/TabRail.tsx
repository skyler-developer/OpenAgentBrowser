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
  const clearDrag = () => { setDragId(null); setDropTarget(null); };

  return (
    <nav className="rail" style={{ width }} data-collapsed={collapsed || undefined} aria-label="标签页侧栏">
      <div className="rail-scroll" ref={scroll} role="tablist" aria-label="标签页" aria-orientation="vertical">
        {tabs.map((tab, index) => (
          <div
            key={tab.id}
            className={`rail-tab ${tab.active ? "active" : ""} ${tab.pinned ? "pinned" : ""} ${dropTarget === index && dragId !== tab.id ? "drop-before" : ""}`}
            title={tab.title || tab.url}
            role="tab"
            tabIndex={0}
            aria-selected={tab.active}
            aria-label={`${tabLabel(tab)}${tab.pinned ? "，已固定" : ""}${tab.muted ? "，已静音" : tab.audible ? "，正在播放音频" : ""}`}
            onKeyDown={(event) => {
              if (event.target !== event.currentTarget || event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey)) {
                event.preventDefault();
                event.stopPropagation();
                void window.oab.shell.popupTabMenu(tab.id);
                return;
              }
              if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                void window.oab.tabs.activate(tab.id);
              } else if (["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) {
                event.preventDefault();
                const visible = Array.from(event.currentTarget.parentElement?.querySelectorAll<HTMLElement>(".rail-tab") ?? []);
                const position = visible.indexOf(event.currentTarget);
                const next = event.key === "Home" ? 0 : event.key === "End" ? visible.length - 1 : (position + (event.key === "ArrowDown" ? 1 : -1) + visible.length) % visible.length;
                visible[next]?.focus();
              }
            }}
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
              if (dragId && dragId !== tab.id && !tab.pinned) {
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
                setDropTarget(index);
              }
            }}
            onDragEnd={clearDrag}
            onDrop={(event) => {
              if (dragId && dragId !== tab.id && !tab.pinned) {
                event.preventDefault();
                void window.oab.tabs.moveTab(dragId, index);
              }
              clearDrag();
            }}
          >
            {tab.loading ? (
              <span className="spinner" aria-label="Loading" />
            ) : tab.favicon ? (
              <img className="favicon" src={tab.favicon} alt="" draggable={false} />
            ) : (
              <span className="favicon fallback" aria-hidden><TabIcon name="page" /></span>
            )}
            {!tab.pinned && !collapsed && (
              <>
                <span className="title">{tabLabel(tab)}</span>
                {tab.audible || tab.muted ? (
                  <span className={`audio ${tab.muted ? "muted" : ""}`} aria-hidden>
                    <TabIcon name={tab.muted ? "muted" : "audio"} />
                  </span>
                ) : null}
                <button
                  className="close"
                  aria-label="Close tab"
                  title={`关闭 ${tabLabel(tab)}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    void window.oab.tabs.close(tab.id);
                  }}
                >
                  <TabIcon name="close" />
                </button>
              </>
            )}
          </div>
        ))}
      </div>
      {!collapsed && (
        <button className="new" aria-label="New tab" onClick={() => void window.oab.tabs.create()}>
          <TabIcon name="plus" />
        </button>
      )}
      {collapsed && (
        <button className="new icon-only" aria-label="New tab" onClick={() => void window.oab.tabs.create()}>
          <TabIcon name="plus" />
        </button>
      )}
    </nav>
  );
}

function TabIcon({ name }: { name: "page" | "audio" | "muted" | "close" | "plus" }) {
  return <svg width={name === "close" ? undefined : 16} height={name === "close" ? undefined : 16} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    {name === "page" ? <><circle cx="8" cy="8" r="5.5" /><path d="M2.5 8h11M8 2.5c-3 3-3 8 0 11 3-3 3-8 0-11Z" /></> : null}
    {name === "audio" || name === "muted" ? <><path d="M2 6h3l3-3v10l-3-3H2Z" />{name === "muted" ? <path d="m11 6 3 4m0-4-3 4" /> : <path d="M11 5a4 4 0 0 1 0 6m2-8a7 7 0 0 1 0 10" />}</> : null}
    {name === "close" ? <path d="m4 4 8 8M12 4l-8 8" /> : null}
    {name === "plus" ? <path d="M3 8h10M8 3v10" /> : null}
  </svg>;
}

/** The in-shell new-tab page has no document title; Chrome labels its tab "New Tab". */
function tabLabel(tab: TabSummary): string {
  if (tab.url === "about:blank" || tab.url === "") return "新标签页";
  return tab.title || tab.url;
}
