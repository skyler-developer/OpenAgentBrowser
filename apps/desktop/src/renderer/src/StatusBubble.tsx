import { useEffect, useState } from "react";
import { LAYOUT } from "../../shared/ipc";

// Chrome shows the link under the pointer in a bubble at the page's bottom-left. Native page views
// cover everything below the strip, so the bubble sits at the right end of the strip instead.
export function StatusBubble({ top }: { top: number }) {
  const [url, setUrl] = useState("");

  useEffect(() => window.oab.shell.onTargetUrl(setUrl), []);
  useEffect(() => {
    // A tab switch or a closed page leaves the last link stale; nothing hovers over anything new.
    const clear = () => setUrl("");
    window.addEventListener("blur", clear);
    return () => window.removeEventListener("blur", clear);
  }, []);

  if (!url) return null;
  return (
    <output className="status-bubble" style={{ top: top + 4, height: LAYOUT.stripHeight - 8 }} title={url}>
      {url}
    </output>
  );
}
