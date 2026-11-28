import { useEffect, useState } from "react";
import type { TabSummary } from "../../shared/ipc";
import { AgentPanel } from "./AgentPanel";
import { AddressBar } from "./AddressBar";

// The shell's UI: a top strip (tabs + address bar) and a right sidebar (agent panel).
// Page views are native WebContentsViews laid out by the main process in the remaining area.
export function App() {
  const [tabs, setTabs] = useState<TabSummary[]>([]);
  const active = tabs.find((t) => t.active);

  useEffect(() => {
    window.oab.tabs.list().then(setTabs);
    return window.oab.tabs.onChanged(setTabs);
  }, []);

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
      </div>
      <aside className="sidebar">
        <AgentPanel activeTab={active} />
      </aside>
    </>
  );
}
