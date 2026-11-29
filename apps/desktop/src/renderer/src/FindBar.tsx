import { useEffect, useRef, useState } from "react";
import type { FindResult } from "../../shared/ipc";

// Find in page bar (matrix E2): top-right overlay over the page area. Enter steps forward,
// Shift-Enter backward, Esc closes and clears the highlight. ⌘G / ⇧⌘G arrive from the menu.
export function FindBar({ railWidth, top, onClose }: { railWidth: number; top: number; onClose(): void }) {
  const [text, setText] = useState("");
  const [result, setResult] = useState<FindResult | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    input.current?.focus();
    const off = window.oab.tabs.onFindResult((next) => setResult(next));
    return () => {
      off();
      void window.oab.tabs.stopFind();
    };
  }, []);

  const step = (forward: boolean) => {
    if (text) void window.oab.tabs.find(text, forward);
  };

  // Menu ⌘G / ⇧⌘G step through the same query while the bar is open.
  useEffect(() => {
    return window.oab.shell.onFindStep((forward) => {
      if (text) void window.oab.tabs.find(text, forward);
    });
  }, [text]);

  return (
    <div className="findbar" style={{ left: railWidth, top }} role="search">
      <input
        ref={input}
        value={text}
        placeholder="页内查找"
        spellCheck={false}
        onChange={(event) => {
          setText(event.target.value);
          void window.oab.tabs.find(event.target.value, true);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            step(!event.shiftKey);
          } else if (event.key === "Escape") {
            event.preventDefault();
            onClose();
          }
        }}
      />
      <span className="findbar-count">{text ? `${result?.activeMatch ?? 0}/${result?.matches ?? 0}` : ""}</span>
      <button className="nav" aria-label="Previous match" onClick={() => step(false)} disabled={!text}>↑</button>
      <button className="nav" aria-label="Next match" onClick={() => step(true)} disabled={!text}>↓</button>
      <button className="nav" aria-label="Close find" onClick={onClose}>✕</button>
    </div>
  );
}
