import { useState } from "react";
import type { TabSummary } from "../../shared/ipc";

// Address bar plus back / forward / reload for the active tab. Enter navigates in the active tab.
// The field shows the active tab's URL, except while the user is editing.
export function AddressBar({ active }: { active?: TabSummary }) {
  const [draft, setDraft] = useState<string | null>(null);
  const value = draft ?? active?.url ?? "";

  const commit = (element: HTMLInputElement) => {
    const input = value.trim();
    setDraft(null);
    if (input) void window.oab.tabs.navigate(input);
    element.blur();
  };

  return (
    <div className="address">
      <button className="nav" disabled={!active?.canGoBack} onClick={() => void window.oab.tabs.back()} aria-label="Back">
        ←
      </button>
      <button className="nav" disabled={!active?.canGoForward} onClick={() => void window.oab.tabs.forward()} aria-label="Forward">
        →
      </button>
      <button className="nav" onClick={() => void window.oab.tabs.reload()} aria-label="Reload">
        ⟳
      </button>
      <input
        className="input"
        value={value}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") commit(event.currentTarget);
          if (event.key === "Escape") {
            setDraft(null);
            event.currentTarget.blur();
          }
        }}
        onBlur={() => setDraft(null)}
        onFocus={(event) => event.currentTarget.select()}
        placeholder="Search or enter address"
        spellCheck={false}
      />
    </div>
  );
}
