import { useEffect, useRef, useState } from "react";
import type { TabSummary } from "../../shared/ipc";
import { AddressBar } from "./AddressBar";
import { AgentPanel, type AgentPanelHandle } from "./AgentPanel";
import { HistoryDrawer } from "./HistoryDrawer";
import { SettingsPage } from "./SettingsPage";

type Overlay = "none" | "history" | "settings";

// The shell's UI: a top strip (tabs + address bar) and a right sidebar (agent panel).
// Page views are native WebContentsViews laid out by the main process in the remaining area.
// The settings page covers the page area (page views are hidden meanwhile); history overlays the sidebar.
export function App() {
  const [tabs, setTabs] = useState<TabSummary[]>([]);
  const [overlay, setOverlay] = useState<Overlay>("none");
  const panel = useRef<AgentPanelHandle>(null);
  const active = tabs.find((t) => t.active);

  useEffect(() => {
    window.oab.tabs.list().then(setTabs);
    return window.oab.tabs.onChanged(setTabs);
  }, []);

  useEffect(() => {
    void window.oab.shell.setPageHidden(overlay === "settings");
  }, [overlay]);

  return (
    <>
      <div className="strip">
        <div className="tabs">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              className={`tab ${tab.active ? "active" : ""}`}
              title={tab.url}
              onClick={() => void window.oab.tabs.activate(tab.id)}
            >
              <span className="title">{tab.title || "New tab"}</span>
              <span
                className="close"
                role="button"
                aria-label="Close tab"
                onClick={(event) => {
                  event.stopPropagation();
                  void window.oab.tabs.close(tab.id);
                }}
              >
                ×
              </span>
            </button>
          ))}
          <button className="new" onClick={() => void window.oab.tabs.create()}>
            +
          </button>
        </div>
        <AddressBar active={active} />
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
      {overlay === "settings" ? <SettingsPage onClose={() => setOverlay("none")} /> : null}
    </>
  );
}
