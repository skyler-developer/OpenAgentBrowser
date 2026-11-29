import { useEffect, useRef, useState } from "react";
import { LAYOUT } from "../../shared/ipc";
import type { LayoutState, TabSummary } from "../../shared/ipc";
import { AddressBar } from "./AddressBar";
import { AgentPanel, type AgentPanelHandle } from "./AgentPanel";
import { HistoryDrawer } from "./HistoryDrawer";
import { NewTabPage } from "./NewTabPage";
import { SettingsPage } from "./SettingsPage";
import { TabRail } from "./TabRail";

type Overlay = "none" | "history" | "settings";

// The shell's UI: a left vertical tab rail, a top bar (address bar), and a right sidebar (agent panel).
// Page views are native WebContentsViews laid out by the main process in the remaining area;
// the rail width here must match LAYOUT, which the main process uses for the native side.
export function App() {
  const [tabs, setTabs] = useState<TabSummary[]>([]);
  const [overlay, setOverlay] = useState<Overlay>("none");
  const [railCollapsed, setRailCollapsed] = useState(false);
  const [showFullUrls, setShowFullUrls] = useState(false);
  const [model, setModel] = useState("");
  const panel = useRef<AgentPanelHandle>(null);
  const active = tabs.find((t) => t.active);
  const railWidth = railCollapsed ? LAYOUT.railCollapsedWidth : LAYOUT.railWidth;
  // The new-tab page is drawn here while its native page view stays hidden N1).
  const isNewTab = !active || active.url === "" || active.url === "about:blank";

  useEffect(() => {
    window.oab.tabs.list().then(setTabs);
    return window.oab.tabs.onChanged(setTabs);
  }, []);

  useEffect(() => {
    void window.oab.settings.get().then((view) => setModel(view.provider.model));
  }, []);

  useEffect(() => {
    void window.oab.shell.layout().then((state: LayoutState) => {
      setRailCollapsed(state.railCollapsed);
      setShowFullUrls(state.showFullUrls);
    });
    return window.oab.shell.onLayoutChanged((state) => {
      setRailCollapsed(state.railCollapsed);
      setShowFullUrls(state.showFullUrls);
    });
  }, []);

  useEffect(() => {
    void window.oab.shell.setPageHidden(overlay === "settings");
  }, [overlay]);

  // Chrome's Cmd+1..9 and Ctrl-Tab work even while the omnibox has focus; TabManager only sees
  // keys that reach the page views, so the shell covers the same keys while it has the focus.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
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
      <div className="rail-slot-fixed" style={{ width: railWidth }}>
        <TabRail tabs={tabs} collapsed={railCollapsed} />
      </div>
      <div className="topbar" style={{ left: railWidth }}>
        <AddressBar active={active} showFullUrls={showFullUrls} />
        <span className="strip-actions">
          <button className="nav" title="新临时窗口（关闭后不保留登录状态）" onClick={() => void window.oab.shell.newTemporaryWindow()}>
            ⧉
          </button>
          <button className={`nav ${overlay === "settings" ? "on" : ""}`} title="设置" onClick={() => setOverlay(overlay === "settings" ? "none" : "settings")}>
            ⚙
          </button>
        </span>
      </div>
      <aside className="sidebar">
        <AgentPanel ref={panel} activeTab={active} onOpenHistory={() => setOverlay("history")} onPromptSent={() => setOverlay((current) => (current === "history" ? "none" : current))} />
        {overlay === "history" ? (
          <HistoryDrawer
            onClose={() => setOverlay("none")}
            onContinue={(sessionFile) => {
              panel.current?.continueConversation(sessionFile);
              setOverlay("none");
            }}
          />
        ) : null}
      </aside>
      {isNewTab && overlay !== "settings" ? <NewTabPage model={model} railWidth={railWidth} /> : null}
      {overlay === "settings" ? <SettingsPage railWidth={railWidth} onClose={() => setOverlay("none")} /> : null}
    </>
  );
}
