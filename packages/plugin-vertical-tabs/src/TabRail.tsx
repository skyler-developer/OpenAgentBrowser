import { useEffect, useRef, useState } from "react";
import { draggedAddress, TAB_DRAG_TYPE, TAB_TEAR_OFF_DISTANCE, type ProductTabs, type ProductUiRegions } from "@pibrowser/plugin-sdk";

// The vertical tab rail (matrix C1): favicon (spinner while loading), audio indicator,
// pinned tabs as a top block, right-click for Chrome's native tab menu, middle-click to close,
// drag to reorder. Collapse (Shift-Cmd-L) shrinks it to a favicon column.
export function TabRail({ tabs, collapsed }: ProductUiRegions["window.verticalTabs"]) {
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<number | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  // Where a tab drag began, in screen coordinates: a drop that barely moved reorders nothing.
  const dragFrom = useRef<[number, number] | null>(null);
  const clearDrag = () => { setDragId(null); setDropTarget(null); dragFrom.current = null; };
  const activeId = tabs.items.find((tab) => tab.active)?.id;
  useEffect(() => {
    scroll.current?.querySelector(".rail-tab.active")?.scrollIntoView({ block: "nearest" });
  }, [activeId]);

  return (
    <nav className="rail" data-pibrowser-tab-view data-collapsed={collapsed || undefined} aria-label="标签页侧栏">
      <div
        className="rail-scroll"
        ref={scroll}
        role="tablist"
        aria-label="标签页"
        aria-orientation="vertical"
        onDragOver={(event) => {
          // A link dragged from a page opens as a tab when it is dropped here.
          if (!dragId) {
            if (draggedAddress(event.dataTransfer) === null) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "link";
            return;
          }
          const target = verticalDropIndex(event.currentTarget, event.clientY, tabs.items);
          if (target === null) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          setDropTarget(target);
        }}
        onDragLeave={(event) => {
          if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
          setDropTarget(null);
        }}
        onDrop={(event) => {
          if (!dragId) {
            const address = draggedAddress(event.dataTransfer);
            if (address) void tabs.create(address);
            return;
          }
          const boundary = verticalDropIndex(event.currentTarget, event.clientY, tabs.items);
          if (boundary !== null) {
            event.preventDefault();
            const from = tabs.items.findIndex(({ id }) => id === dragId);
            const to = boundary - (from < boundary ? 1 : 0);
            if (from >= 0 && to !== from) void tabs.move(dragId, to);
          }
          clearDrag();
        }}
      >
        {tabs.items.map((tab, index) => {
          const role = tab.taskRole ? ROLE_LABEL[tab.taskRole] : "";
          return <div
            key={tab.id}
            data-tab-id={tab.id}
            className={`rail-tab ${tab.active ? "active" : ""} ${tab.pinned ? "pinned" : ""} ${dragId === tab.id ? "dragging" : ""} ${dropTarget === index && dragId !== tab.id ? "drop-before" : ""} ${dropTarget === tabs.items.length && index === tabs.items.length - 1 && dragId !== tab.id ? "drop-after" : ""}`}
            title={`${tab.title || tab.url}${role ? `（${role}）` : ""}`}
            role="tab"
            tabIndex={0}
            aria-selected={tab.active}
            aria-label={`${tabLabel(tab)}${tab.pinned ? "，已固定" : ""}${tab.muted ? "，已静音" : tab.audible ? "，正在播放音频" : ""}${role ? `，${role}` : ""}`}
            onKeyDown={(event) => {
              if (event.target !== event.currentTarget || event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey)) {
                event.preventDefault();
                event.stopPropagation();
                void tabs.openContextMenu(tab.id);
                return;
              }
              if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                void tabs.activate(tab.id);
              } else if (["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) {
                event.preventDefault();
                const visible = Array.from(event.currentTarget.parentElement?.querySelectorAll<HTMLElement>(".rail-tab") ?? []);
                const position = visible.indexOf(event.currentTarget);
                const next = event.key === "Home" ? 0 : event.key === "End" ? visible.length - 1 : (position + (event.key === "ArrowDown" ? 1 : -1) + visible.length) % visible.length;
                visible[next]?.focus();
              }
            }}
            onClick={(event) => { if (event.detail === 0) void tabs.activate(tab.id); }}
            onMouseDown={(event) => {
              if (event.button === 0 && !tab.active && !(event.target as HTMLElement).closest("button")) void tabs.activate(tab.id);
            }}
            onAuxClick={(event) => {
              // Middle click closes the tab, as in Chrome.
              if (event.button === 1) {
                event.preventDefault();
                void tabs.close(tab.id);
              }
            }}
            onContextMenu={(event) => {
              // The native menu lives in the main process (it needs Menu.popup).
              event.preventDefault();
              void tabs.openContextMenu(tab.id);
            }}
            draggable={!tab.pinned}
            onDragStart={(event) => {
              dragFrom.current = [window.screenX + event.clientX, window.screenY + event.clientY];
              setDragId(tab.id);
              event.dataTransfer.effectAllowed = "move";
              event.dataTransfer.setData(TAB_DRAG_TYPE, tab.id);
            }}
            onDragEnd={(event) => {
              clearDrag();
              // Dropped off every window, the tab becomes its own window where the pointer is, as in Chrome.
              const from = dragFrom.current;
              const x = window.screenX + event.clientX;
              const y = window.screenY + event.clientY;
              if (from && Math.hypot(x - from[0], y - from[1]) >= TAB_TEAR_OFF_DISTANCE) void tabs.dragEnd(tab.id, x, y);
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
                {role ? <span className="role" data-role={tab.taskRole} aria-hidden="true">{role}</span> : null}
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
                    void tabs.close(tab.id);
                  }}
                >
                  <TabIcon name="close" />
                </button>
              </>
            )}
          </div>;
        })}
      </div>
      <button className={collapsed ? "new icon-only" : "new"} aria-label="New tab" title="新标签页（⌘T）" onClick={() => void tabs.create()}>
        <TabIcon name="plus" />
        {!collapsed && <span className="new-label">新标签页</span>}
      </button>
    </nav>
  );
}

function verticalDropIndex(root: HTMLElement, clientY: number, items: ProductTabs["items"]): number | null {
  const regular = Array.from(root.querySelectorAll<HTMLElement>(".rail-tab:not(.pinned)"));
  if (!regular.length) return null;
  for (const element of regular) {
    const rect = element.getBoundingClientRect();
    if (clientY < rect.top + rect.height / 2) return items.findIndex(({ id }) => id === element.dataset.tabId);
  }
  return items.length;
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
function tabLabel(tab: ProductTabs["items"][number]): string {
  if (tab.url === "about:blank" || tab.url === "") return "新标签页";
  return tab.title || tab.url;
}

/** Task-browser roles a tab carries, in the user's vocabulary; user-original stays unlabelled. */
const ROLE_LABEL: Record<NonNullable<ProductTabs["items"][number]["taskRole"]>, string> = {
  scratch: "临时",
  result: "结果",
  "login-handoff": "待接管",
  "user-original": "",
};
