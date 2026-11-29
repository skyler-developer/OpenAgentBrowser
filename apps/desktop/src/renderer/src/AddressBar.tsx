import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { OmniboxSuggestion, TabSummary } from "../../shared/ipc";

// Address bar (matrix D2–D9): URL/search input with a suggestions dropdown (history + engine
// suggestions), inline completion of the top suggestion, site-info popup, zoom indicator, and
// Chrome's reload variants. Enter navigates via the main process; editing always shows the full URL.
export function AddressBar({
  active,
  showFullUrls,
  bookmarked,
  onToggleBookmark,
}: {
  active?: TabSummary;
  showFullUrls: boolean;
  bookmarked: boolean;
  onToggleBookmark(): void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<OmniboxSuggestion[]>([]);
  const [selected, setSelected] = useState(-1);
  const [siteOpen, setSiteOpen] = useState(false);
  const [zoomOpen, setZoomOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const requestSeq = useRef(0);
  /** Set on focus; the layout effect selects all once the full-URL value has committed. Selecting
   * inside the focus handler is too early: React re-renders with the full URL afterwards and moves
   * the caret to the end, so typing would append instead of replace. */
  const selectPending = useRef(false);
  const longPress = useRef<number | null>(null);
  const compact = displayUrl(active?.url ?? "", showFullUrls);
  const open = draft !== null && suggestions.length > 0;

  // Inline completion (D4): the top search suggestion appears selected after what was typed.
  const top = open ? suggestions[0] : undefined;
  const inline = top && top.kind === "suggest" && draft !== null && top.text.toLowerCase().startsWith(draft.toLowerCase()) && top.text.length > draft.length ? top.text : null;
  const value = draft !== null ? (inline ?? draft) : compact;

  useEffect(() => {
    // Clearing on blur is enough; the dropdown is only rendered while `draft` is set.
    if (draft === null) return;
    const seq = ++requestSeq.current;
    // History rows come without network so the dropdown opens immediately; engine suggestions merge in.
    void window.oab.omnibox.suggest(draft).then((rows) => {
      if (seq !== requestSeq.current) return;
      setSuggestions(rows);
      setSelected(-1);
    });
    const timer = window.setTimeout(() => {
      void window.oab.omnibox.searchSuggest(draft).then((rows) => {
        if (seq !== requestSeq.current) return;
        setSuggestions((current) => [...current.filter((row) => row.kind === "history"), ...rows].slice(0, 8));
      });
    }, 180);
    return () => window.clearTimeout(timer);
  }, [draft]);

  useEffect(() => {
    if (!inline || !input.current || draft === null) return;
    input.current.setSelectionRange(draft.length, inline.length);
  }, [inline, draft]);

  useEffect(() => {
    return window.oab.shell.onFocusAddressBar(() => input.current?.focus());
  }, []);

  useLayoutEffect(() => {
    if (!selectPending.current || !input.current || draft === null) return;
    selectPending.current = false;
    input.current.select();
  }, [draft]);

  const choose = (row: OmniboxSuggestion) => {
    const target = row.kind === "history" ? row.url ?? row.text : row.text;
    setDraft(null);
    setSuggestions([]);
    setSelected(-1);
    input.current?.blur();
    if (target.trim()) void window.oab.tabs.navigate(target);
  };

  const removeRow = async (row: OmniboxSuggestion) => {
    if (row.kind !== "history" || row.id === undefined) return;
    await window.oab.omnibox.removeHistory(row.id);
    const rows = await window.oab.omnibox.suggest(draft ?? "");
    setSuggestions((current) => [...rows, ...current.filter((existing) => existing.kind === "suggest")]);
    setSelected(-1);
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      const row = open && selected >= 0 ? suggestions[selected] : null;
      if (row) choose(row);
      else {
        const target = value.trim();
        setDraft(null);
        setSuggestions([]);
        input.current?.blur();
        if (target) void window.oab.tabs.navigate(target);
      }
      return;
    }
    if (event.key === "Escape") {
      setDraft(null);
      setSuggestions([]);
      input.current?.blur();
      return;
    }
    if (event.key === "ArrowDown" && open) {
      event.preventDefault();
      setSelected((current) => Math.min(suggestions.length - 1, current + 1));
      return;
    }
    if (event.key === "ArrowUp" && open) {
      event.preventDefault();
      setSelected((current) => Math.max(-1, current - 1));
      return;
    }
    if (event.key === "Backspace" && event.shiftKey && open && selected >= 0) {
      const row = suggestions[selected];
      if (row?.kind === "history") {
        event.preventDefault();
        void removeRow(row);
      }
    }
  };

  const host = hostOf(active?.url ?? "");
  const secure = (active?.url ?? "").startsWith("https:");
  const zoom = active?.zoomPercent ?? 100;

  return (
    <div className="address">
      <button className="nav arrow" aria-label="Back" title="后退（⌘[）" disabled={!active?.canGoBack} onClick={() => void window.oab.tabs.back()}>
        <Chevron dir="back" />
      </button>
      <button className="nav arrow" aria-label="Forward" title="前进（⌘]）" disabled={!active?.canGoForward} onClick={() => void window.oab.tabs.forward()}>
        <Chevron dir="forward" />
      </button>
      <button
        className="nav"
        aria-label="Reload"
        title="重新加载（右键或长按：普通/硬刷新/清缓存硬刷新）"
        onClick={() => void window.oab.tabs.reload()}
        onContextMenu={(event) => {
          event.preventDefault();
          void window.oab.shell.popupReloadMenu();
        }}
        onMouseDown={() => {
          longPress.current = window.setTimeout(() => void window.oab.shell.popupReloadMenu(), 550);
        }}
        onMouseUp={() => {
          if (longPress.current !== null) window.clearTimeout(longPress.current);
        }}
        onMouseLeave={() => {
          if (longPress.current !== null) window.clearTimeout(longPress.current);
        }}
      >
        ⟳
      </button>
      <button
        className={`nav ${siteOpen ? "on" : ""}`}
        title={secure ? "连接安全" : host ? "连接不安全" : "站点信息"}
        onClick={() => {
          setSiteOpen((current) => !current);
          setZoomOpen(false);
        }}
        aria-label="Site information"
      >
        {/* Chrome replaced the padlock with this tune icon in Chrome 117; insecure pages keep a warning. */}
        {host && !secure ? "⚠" : <TuneIcon />}
      </button>
      <div className="omnibox">
        <input
          ref={input}
          className="input"
          value={value}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onKeyDown}
          onFocus={() => {
            selectPending.current = true;
            setDraft(active?.url ?? "");
          }}
          onBlur={() => {
            setDraft(null);
            setSuggestions([]);
            setSelected(-1);
          }}
          onContextMenu={(event) => {
            event.preventDefault();
            void window.oab.shell.popupOmniboxMenu();
          }}
          placeholder="搜索或输入网址"
          spellCheck={false}
        />
        {open ? (
          <div className="suggestions" role="listbox">
            {suggestions.map((row, index) => (
              <div
                key={`${row.kind}-${row.id ?? row.text}-${index}`}
                className={`suggest-row ${index === selected ? "on" : ""}`}
                role="option"
                aria-selected={index === selected}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(row)}
                onMouseEnter={() => setSelected(index)}
              >
                <span className="suggest-icon">{row.kind === "history" ? "🕘" : "🔍"}</span>
                <span className="suggest-text">{highlight(row.text, draft ?? "")}</span>
                {row.kind === "history" ? (
                  <button
                    className="suggest-remove"
                    aria-label="Remove from history"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={(event) => {
                      event.stopPropagation();
                      void removeRow(row);
                    }}
                  >
                    ×
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}
        <button
          className={`nav star ${bookmarked ? "on" : ""}`}
          title={bookmarked ? "取消收藏（⌘D）" : "收藏此页（⌘D）"}
          aria-label="Bookmark this page"
          disabled={(active?.url ?? "").startsWith("about:") || !active?.url}
          onClick={onToggleBookmark}
        >
          {bookmarked ? "★" : "☆"}
        </button>
      </div>
      {zoom !== 100 ? (
        <button className={`nav zoom-chip ${zoomOpen ? "on" : ""}`} onClick={() => setZoomOpen((current) => !current)} title="缩放">
          {zoom}%
        </button>
      ) : null}
      {siteOpen ? (
        <div className="site-panel" role="dialog">
          <strong>{host || "此页面"}</strong>
          <p className={secure ? "ok" : "warn"}>{secure ? "连接安全" : host ? "此页面不安全（不是 HTTPS）" : "尚未加载页面"}</p>
          <hr />
          <button disabled title="随书签批次提供">网站设置</button>
          <button disabled title="随权限批次提供">Cookie 与网站数据</button>
        </div>
      ) : null}
      {zoomOpen ? (
        <div className="zoom-panel" role="dialog">
          <button onClick={() => void window.oab.tabs.zoomOut()} aria-label="Zoom out">−</button>
          <button onClick={() => void window.oab.tabs.zoomReset()}>{zoom}%</button>
          <button onClick={() => void window.oab.tabs.zoomIn()} aria-label="Zoom in">＋</button>
        </div>
      ) : null}
    </div>
  );
}

/** D2: unfocused shows the URL without the https:// scheme, the www. prefix and the root slash
 * (Chrome's compact form: `https://www.example.com/` shows as `example.com`); the in-shell new-tab
 * page shows an empty bar, as Chrome does. */
function displayUrl(url: string, full: boolean): string {
  if (url === "" || url === "about:blank") return "";
  if (full) return url;
  const compact = url.replace(/^https:\/\//i, "").replace(/^(?:www\.)/i, "");
  return /^[^/]+\/$/.test(compact) ? compact.slice(0, -1) : compact;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

/** Bolds the first case-insensitive match of the query inside the row text (D4). */
function highlight(text: string, needle: string) {
  const query = needle.trim();
  if (!query) return text;
  const index = text.toLowerCase().indexOf(query.toLowerCase());
  if (index < 0) return text;
  return (
    <>
      {text.slice(0, index)}
      <b>{text.slice(index, index + query.length)}</b>
      {text.slice(index + query.length)}
    </>
  );
}

/** Chrome's toolbar chevrons, drawn as paths so they stay crisp at any DPI. */
function Chevron({ dir }: { dir: "back" | "forward" }) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden>
      <path
        d={dir === "back" ? "M10 3 L5 8 L10 13" : "M6 3 L11 8 L6 13"}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** The site-info glyph Chrome shows in place of the old padlock (two sliders with knobs). */
function TuneIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden>
      <path d="M2.5 5.5h11M2.5 10.5h11" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      <circle cx="10" cy="5.5" r="1.7" fill="currentColor" />
      <circle cx="6" cy="10.5" r="1.7" fill="currentColor" />
    </svg>
  );
}
