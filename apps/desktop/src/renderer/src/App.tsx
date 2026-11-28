import { useEffect, useState } from "react";
import type { TabSummary } from "../../shared/ipc";

// The shell's UI for now: a tab strip. Page views are native WebContentsViews laid out below it.
export function App() {
  const [tabs, setTabs] = useState<TabSummary[]>([]);

  useEffect(() => {
    window.oab.tabs.list().then(setTabs);
    return window.oab.tabs.onChanged(setTabs);
  }, []);

  return (
    <div className="strip">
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
  );
}
