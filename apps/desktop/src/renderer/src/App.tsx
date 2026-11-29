import { useEffect, useRef, useState } from "react";
import { LAYOUT } from "../../shared/ipc";
import type { BookmarkEntry, LayoutState, TabLayout, TabSummary } from "../../shared/ipc";
import { AddressBar } from "./AddressBar";
import { AgentPanel, type AgentPanelHandle } from "./AgentPanel";
import { BookmarksBar } from "./BookmarksBar";
import { DownloadsBubble, DownloadsPage } from "./Downloads";
import { FindBar } from "./FindBar";
import { HistoryDrawer } from "./HistoryDrawer";
import { HistoryPage } from "./HistoryPage";
import { NewTabPage } from "./NewTabPage";
import { PermissionPrompt } from "./PermissionPrompt";
import { SettingsPage } from "./SettingsPage";
import { TabRail } from "./TabRail";
import { TabStrip } from "./TabStrip";

/** Page-area overlays hide the native page views while they are open. */
type Overlay = "none" | "taskHistory" | "settings" | "browserHistory" | "downloads";
const PAGE_OVERLAYS: Overlay[] = ["settings", "browserHistory", "downloads"];

// The shell's UI: a left vertical tab rail, a top bar (address bar), and a right sidebar (agent panel).
// Page views are native WebContentsViews laid out by the main process in the remaining area;
// every width/height here must match LAYOUT and the main process's contentBounds math.
export function App() {
  const [tabs, setTabs] = useState<TabSummary[]>([]);
  const [overlay, setOverlay] = useState<Overlay>("none");
  const [tabLayout, setTabLayout] = useState<TabLayout>("horizontal");
  const [railCollapsed, setRailCollapsed] = useState(false);
  const [showFullUrls, setShowFullUrls] = useState(false);
  const [showBookmarksBar, setShowBookmarksBar] = useState(false);
  const [panelWidth, setPanelWidth] = useState(360);
  const [panelVisible, setPanelVisible] = useState(true);
  const [bookmarks, setBookmarks] = useState<BookmarkEntry[]>([]);
  const [model, setModel] = useState("");
  const [findOpen, setFindOpen] = useState(false);
  const panel = useRef<AgentPanelHandle>(null);
  const active = tabs.find((t) => t.active);
  // Horizontal Chrome-like strip by default; the vertical rail stays available from the View menu.
  const vertical = tabLayout === "vertical";
  const railWidth = vertical ? (railCollapsed ? LAYOUT.railCollapsedWidth : LAYOUT.railWidth) : 0;
  const stripTop = vertical ? 0 : LAYOUT.tabStripHeight;
  const pageTop = vertical ? LAYOUT.stripHeight : LAYOUT.tabStripHeight + LAYOUT.stripHeight;
  const band = showBookmarksBar ? 32 : 0;
  // The new-tab page is drawn here while its native page view stays hidden (N1).
  const isNewTab = !active || active.url === "" || active.url === "about:blank";
  const currentBookmark = active ? bookmarks.find((bookmark) => bookmark.url === active.url) : undefined;

  useEffect(() => {
    window.oab.tabs.list().then(setTabs);
    return window.oab.tabs.onChanged(setTabs);
  }, []);

  useEffect(() => {
    void window.oab.settings.get().then((view) => setModel(view.provider.model));
  }, []);

  useEffect(() => {
    void window.oab.bookmarks.list().then(setBookmarks);
    return window.oab.bookmarks.onChanged(setBookmarks);
  }, []);

  useEffect(() => {
    void window.oab.shell.layout().then((state: LayoutState) => {
      setTabLayout(state.tabLayout);
      setRailCollapsed(state.railCollapsed);
      setShowFullUrls(state.showFullUrls);
      setShowBookmarksBar(state.showBookmarksBar);
      setPanelWidth(state.panelWidth);
      setPanelVisible(state.panelVisible);
    });
    return window.oab.shell.onLayoutChanged((state) => {
      setTabLayout(state.tabLayout);
      setRailCollapsed(state.railCollapsed);
      setShowFullUrls(state.showFullUrls);
      setShowBookmarksBar(state.showBookmarksBar);
      setPanelWidth(state.panelWidth);
      setPanelVisible(state.panelVisible);
    });
  }, []);

  // Every overlay and the top bar end where the sidebar begins; one CSS variable keeps them in sync
  // with the main process's contentBounds math (A1). The header variables carry the tab layout.
  useEffect(() => {
    const style = document.documentElement.style;
    style.setProperty("--panel-w", `${panelVisible ? panelWidth : 0}px`);
    style.setProperty("--rail-w", `${railWidth}px`);
    style.setProperty("--strip-top", `${stripTop}px`);
    // The header is the tab strip plus the omnibox row; the page area (and the panel beside it)
    // starts below the optional bookmarks band on top of that.
    style.setProperty("--header-h", `${pageTop}px`);
    style.setProperty("--page-top", `${pageTop + band}px`);
    // With the vertical rail the panel hugs the omnibox row and the bookmarks bar stays beside it;
    // with horizontal tabs both run the full width, so the panel starts below the whole header.
    style.setProperty("--panel-top", `${vertical ? pageTop : pageTop + band}px`);
    // Horizontal tabs let the omnibox row and the bookmarks bar run the full window width;
    // the vertical rail keeps them ending at the sidebar.
    style.setProperty("--topbar-right", vertical ? `${panelVisible ? panelWidth : 0}px` : "0px");
  }, [panelVisible, panelWidth, railWidth, stripTop, pageTop, band, vertical]);

  useEffect(() => {
    void window.oab.shell.setPageHidden(PAGE_OVERLAYS.includes(overlay));
  }, [overlay]);

  // Menu-driven actions (⌘D / ⌘F / ⌘Y / ⌘⇧J and the Bookmarks bar toggle).
  useEffect(() => {
    const offHistory = window.oab.shell.onOpenHistory(() => setOverlay("browserHistory"));
    const offDownloads = window.oab.shell.onOpenDownloads(() => setOverlay("downloads"));
    const offFind = window.oab.shell.onOpenFind(() => setFindOpen(true));
    return () => {
      offHistory();
      offDownloads();
      offFind();
    };
  }, []);

  // ⌘D: toggle a bookmark for the current page. The star button does the same.
  const toggleBookmark = () => {
    if (!active || !/^https?:/.test(active.url)) return;
    const existing = bookmarks.find((bookmark) => bookmark.url === active.url);
    if (existing) void window.oab.bookmarks.remove(existing.id);
    else void window.oab.bookmarks.add(active.title || active.url, active.url, active.favicon);
  };

  useEffect(() => {
    return window.oab.shell.onToggleBookmark(toggleBookmark);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- toggleBookmark closes over the latest tabs/bookmarks state
  }, [tabs, bookmarks]);

  // Chrome's Cmd+1..9 and Ctrl-Tab work even while the omnibox has focus; TabManager only sees
  // keys that reach the page views, so the shell covers the same keys while it has the focus.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && event.key === "\\") {
        // Cmd-\ also arrives through the View menu; this is the fallback when the shell has focus.
        event.preventDefault();
        void window.oab.shell.togglePanel();
        return;
      }
      if (event.ctrlKey && !event.metaKey && !event.altKey && event.key === "Tab") {
        event.preventDefault();
        const index = tabs.findIndex((tab) => tab.active);
        const next = (index + (event.shiftKey ? -1 : 1) + tabs.length) % tabs.length;
        if (tabs[next]) void window.oab.tabs.activate(tabs[next].id);
        return;
      }
      if (event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && /^[1-9]$/.test(event.key)) {
        const n = Number(event.key);
        const target = n === 9 ? tabs[tabs.length - 1] : tabs[n - 1];
        if (target) {
          event.preventDefault();
          void window.oab.tabs.activate(target.id);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [tabs]);

  return (
    <>
      {vertical ? (
        <div className="rail-slot-fixed" style={{ width: railWidth }}>
          <TabRail tabs={tabs} collapsed={railCollapsed} />
        </div>
      ) : (
        <TabStrip tabs={tabs} />
      )}
      <div className="topbar" style={{ left: railWidth, top: stripTop }}>
        <AddressBar active={active} showFullUrls={showFullUrls} bookmarked={Boolean(currentBookmark)} onToggleBookmark={toggleBookmark} />
        <span className="strip-actions">
          <button className="nav" title="新临时窗口（关闭后不保留登录状态）" onClick={() => void window.oab.shell.newTemporaryWindow()}>
            ⧉
          </button>
          <button className={`nav ${overlay === "settings" ? "on" : ""}`} title="设置" onClick={() => setOverlay(overlay === "settings" ? "none" : "settings")}>
            ⚙
          </button>
          <button
            className={`chat-toggle ${panelVisible ? "on" : ""}`}
            title="显示 / 隐藏 Agent 面板（⌘\\）"
            aria-pressed={panelVisible}
            onClick={() => void window.oab.shell.togglePanel()}
          >
            »&nbsp;Chat
          </button>
        </span>
      </div>
      {showBookmarksBar ? <BookmarksBar bookmarks={bookmarks} railWidth={railWidth} top={stripTop + LAYOUT.stripHeight} /> : null}
      {panelVisible ? (
        <>
          <div
            className="panel-resizer"
            role="separator"
            aria-label="调整面板宽度"
            style={{ right: panelWidth - 6 }}
            onMouseDown={(event) => {
              event.preventDefault();
              const startX = event.clientX;
              const startWidth = panelWidth;
              // The handle lives inside the sidebar, so the mousedown lands in the renderer; Chromium
              // keeps sending the drag to the view that received the press, so the page view can stay
              // visible and resize live (no curtain, no black frame).
              let lastSent = 0;
              const onMove = (move: MouseEvent) => {
                const width = Math.max(280, Math.min(560, startWidth + (startX - move.clientX)));
                setPanelWidth(width);
                const now = performance.now();
                if (now - lastSent > 40) {
                  lastSent = now;
                  void window.oab.shell.setPanelWidth(width);
                }
              };
              const onUp = (up: MouseEvent) => {
                window.removeEventListener("mousemove", onMove);
                window.removeEventListener("mouseup", onUp);
                void window.oab.shell.setPanelWidth(Math.max(280, Math.min(560, startWidth + (startX - up.clientX))));
              };
              window.addEventListener("mousemove", onMove);
              window.addEventListener("mouseup", onUp);
            }}
          />
          <aside className="sidebar" style={{ width: panelWidth }}>
            <AgentPanel ref={panel} model={model} activeTab={active} onOpenHistory={() => setOverlay("taskHistory")} onPromptSent={() => setOverlay((current) => (current === "taskHistory" ? "none" : current))} />
            {overlay === "taskHistory" ? (
              <HistoryDrawer
                onClose={() => setOverlay("none")}
                onOpenTask={(task) => {
                  void window.oab.history.get(task.id).then((detail) => {
                    if (!detail) return;
                    panel.current?.continueConversation({
                      sessionFile: detail.sessionFile,
                      prompt: detail.text,
                      mode: detail.mode,
                      outcome: detail.outcome,
                      startedAt: detail.startedAt,
                      events: detail.events,
                    });
                    setOverlay("none");
                  });
                }}
              />
            ) : null}
          </aside>
        </>
      ) : null}
      {findOpen && overlay === "none" ? (
        <FindBar
          railWidth={railWidth}
          top={pageTop + band}
          onClose={() => {
            setFindOpen(false);
            void window.oab.tabs.stopFind();
          }}
        />
      ) : null}
      {isNewTab && overlay === "none" ? <NewTabPage model={model} railWidth={railWidth} top={pageTop + band} /> : null}
      {overlay === "settings" ? <SettingsPage railWidth={railWidth} onClose={() => setOverlay("none")} /> : null}
      {overlay === "browserHistory" ? <HistoryPage railWidth={railWidth} onClose={() => setOverlay("none")} /> : null}
      {overlay === "downloads" ? <DownloadsPage railWidth={railWidth} onClose={() => setOverlay("none")} /> : null}
      <DownloadsBubble railWidth={railWidth} onOpenAll={() => setOverlay("downloads")} />
      <PermissionPrompt railWidth={railWidth} />
    </>
  );
}
