import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { OmniboxSuggestion, TabSummary } from "../../shared/ipc";

// Address bar (matrix D2–D9): URL/search input with a suggestions dropdown (history + engine
// suggestions), inline completion of the top suggestion, site-info popup, zoom indicator, and
// Chrome's reload variants. Enter navigates via the main process; editing always shows the full URL.
type AddressBarProps = {
  active?: TabSummary;
  showFullUrls: boolean;
  bookmarked: boolean;
  onToggleBookmark(): void;
};

export function AddressBar({ active, showFullUrls, bookmarked, onToggleBookmark }: AddressBarProps) {
  const context = `${active?.id ?? ""}:${active?.url ?? ""}`;
  const [edit, setEdit] = useState<{ context: string; text: string } | null>(null);
  const draft = edit?.context === context ? edit.text : null;
  const [suggestions, setSuggestions] = useState<OmniboxSuggestion[]>([]);
  const [selected, setSelected] = useState(-1);
  const [dismissed, setDismissed] = useState(false);
  const [composing, setComposing] = useState(false);
  const composition = useRef(false);
  const [inlineAllowed, setInlineAllowed] = useState(false);
  const [zoomFocused, setZoomFocused] = useState(false);
  const [popover, setPopover] = useState<{ kind: "site" | "zoom"; context: string } | null>(null);
  const siteOpen = popover?.context === context && popover.kind === "site";
  const zoomOpen = popover?.context === context && popover.kind === "zoom";
  const siteTrigger = useRef<HTMLButtonElement>(null);
  const zoomTrigger = useRef<HTMLButtonElement>(null);
  const sitePanel = useRef<HTMLDivElement>(null);
  const zoomPanel = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const ids = useId();
  const requestSeq = useRef(0);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const setDraft = (text: string | null) => {
    ++requestSeq.current;
    setEdit(text === null ? null : { context, text });
    setSuggestions([]);
    setSelected(-1);
    setDismissed(false);
  };
  /** Set on focus; the layout effect selects all once the full-URL value has committed. Selecting
   * inside the focus handler is too early: React re-renders with the full URL afterwards and moves
   * the caret to the end, so typing would append instead of replace. */
  const selectPending = useRef(false);
  const longPress = useRef<number | null>(null);
  const compact = displayUrl(active?.url ?? "", showFullUrls);
  const open = draft !== null && !composing && !dismissed && suggestions.length > 0;

  // Inline completion (D4): the top search suggestion appears selected after what was typed.
  const top = open ? suggestions[0] : undefined;
  const inline = inlineAllowed && selected < 0 && top && top.kind === "suggest" && draft && top.text.toLowerCase().startsWith(draft.toLowerCase()) && top.text.length > draft.length ? top.text : null;
  const selectedRow = open && selected >= 0 ? suggestions[selected] : undefined;
  const value = selectedRow ? (selectedRow.kind === "history" ? selectedRow.url ?? selectedRow.text : selectedRow.text) : draft !== null ? (inline ?? draft) : compact;

  useEffect(() => {
    if (draft === null || composing || dismissed) return;
    const requests = requestSeq;
    const seq = ++requests.current;
    let live = true;
    let history: OmniboxSuggestion[] = [];
    let engine: OmniboxSuggestion[] = [];
    const publish = () => {
      if (!live || seq !== requestSeq.current) return;
      setSuggestions([...history, ...engine].slice(0, 8));
    };
    // Keep both sources even when the network response wins the race.
    void window.oab.omnibox.suggest(draft).then((rows) => {
      history = rows;
      publish();
    }).catch(() => undefined);
    const timer = window.setTimeout(() => {
      void window.oab.omnibox.searchSuggest(draft).then((rows) => {
        engine = rows;
        publish();
      }).catch(() => undefined);
    }, 180);
    return () => { live = false; ++requests.current; window.clearTimeout(timer); };
  }, [draft, context, composing, dismissed]);

  useEffect(() => {
    if (composition.current || !inline || !input.current || draft === null) return;
    input.current.setSelectionRange(draft.length, inline.length);
  }, [inline, draft]);

  useEffect(() => {
    return window.oab.shell.onFocusAddressBar(() => {
      if (input.current === document.activeElement) input.current?.select();
      else input.current?.focus();
    });
  }, []);

  const previousContext = useRef(context);
  useLayoutEffect(() => {
    if (previousContext.current !== context) {
      previousContext.current = context;
      if (document.activeElement === input.current && !composition.current) input.current?.select();
    }
  }, [context]);

  useLayoutEffect(() => {
    if (!selectPending.current || !input.current || draft === null) return;
    selectPending.current = false;
    input.current.select();
  }, [draft]);

  const choose = (row: OmniboxSuggestion) => {
    const target = row.kind === "history" ? row.url ?? row.text : row.text;
    setDraft(null);
    input.current?.blur();
    if (target.trim()) void window.oab.tabs.navigate(target);
  };

  const removeRow = async (row: OmniboxSuggestion) => {
    if (row.kind !== "history" || row.id === undefined) return;
    const seq = ++requestSeq.current;
    try {
      await window.oab.omnibox.removeHistory(row.id);
      if (!mounted.current || seq !== requestSeq.current) return;
      setSuggestions((current) => current.filter((existing) => existing.kind !== "history" || existing.id !== row.id));
      setSelected(-1);
    } catch { /* Leave the row available to retry if removal fails. */ }
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (composition.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "Enter") {
      event.preventDefault();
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
      event.preventDefault();
      event.stopPropagation();
      if (open) {
        ++requestSeq.current;
        setDismissed(true);
        setSelected(-1);
        setInlineAllowed(false);
      } else {
        setDraft(null);
        input.current?.blur();
      }
      return;
    }
    if (event.key === "ArrowDown" && open) {
      event.preventDefault();
      ++requestSeq.current; // Freeze row identities while the user is choosing.
      setSelected((current) => Math.min(suggestions.length - 1, current + 1));
      return;
    }
    if (event.key === "ArrowUp" && open) {
      event.preventDefault();
      ++requestSeq.current;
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

  useEffect(() => {
    if (!siteOpen && !zoomOpen) return;
    const trigger = siteOpen ? siteTrigger.current : zoomTrigger.current;
    const panel = siteOpen ? sitePanel.current : zoomPanel.current;
    // Nonmodal: no focus trap. Tab leaves naturally; outside clicks never steal focus back.
    if (siteOpen) panel?.focus();
    else panel?.querySelector<HTMLButtonElement>("button")?.focus();
    const outside = (event: Event) => {
      if (event.target instanceof Node && !panel?.contains(event.target) && !trigger?.contains(event.target)) setPopover(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      event.stopPropagation();
      setPopover(null);
      trigger?.focus();
    };
    const blur = () => setPopover(null);
    // Native page focus may leave the renderer without a DOM pointer/focusin event.
    const focusOut = (event: FocusEvent) => { if (!event.relatedTarget) setPopover(null); };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    document.addEventListener("focusout", focusOut);
    document.addEventListener("keydown", escape, true);
    window.addEventListener("blur", blur);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("focusout", focusOut);
      document.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", blur);
    };
  }, [siteOpen, zoomOpen]);

  useEffect(() => () => {
    if (longPress.current !== null) window.clearTimeout(longPress.current);
  }, []);

  useEffect(() => {
    if (open && selected >= 0) document.getElementById(`${ids}-option-${selected}`)?.scrollIntoView({ block: "nearest" });
  }, [open, selected, ids]);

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
        onMouseDown={(event) => {
          if (event.button !== 0) return;
          longPress.current = window.setTimeout(() => void window.oab.shell.popupReloadMenu(), 550);
        }}
        onMouseUp={() => {
          if (longPress.current !== null) window.clearTimeout(longPress.current);
        }}
        onMouseLeave={() => {
          if (longPress.current !== null) window.clearTimeout(longPress.current);
        }}
      >
        <Icon name="reload" />
      </button>
      <button
        className={`nav ${siteOpen ? "on" : ""}`}
        title={secure ? "连接安全" : host ? "连接不安全" : "站点信息"}
        ref={siteTrigger}
        onClick={() => setPopover(siteOpen ? null : { kind: "site", context })}
        aria-label="Site information"
        aria-haspopup="dialog"
        aria-expanded={siteOpen}
        aria-controls={siteOpen ? `${ids}-site` : undefined}
      >
        {/* Chrome replaced the padlock with this tune icon in Chrome 117; insecure pages keep a warning. */}
        {host && !secure ? <Icon name="warning" /> : <TuneIcon />}
      </button>
      <div className="omnibox">
        <input
          ref={input}
          className="input"
          value={value}
          role="combobox"
          aria-label="搜索或输入网址"
          aria-autocomplete="both"
          aria-expanded={open}
          aria-controls={open ? `${ids}-suggestions` : undefined}
          aria-activedescendant={selectedRow ? `${ids}-option-${selected}` : undefined}
          autoComplete="off"
          onChange={(event) => {
            const native = event.nativeEvent as InputEvent;
            setInlineAllowed(!composition.current && native.inputType === "insertText" && event.target.selectionStart === event.target.value.length);
            setDraft(event.target.value);
          }}
          onCompositionStart={(event) => {
            composition.current = true;
            setComposing(true);
            setInlineAllowed(false);
            setDraft(event.currentTarget.value);
          }}
          onCompositionEnd={(event) => {
            composition.current = false;
            setComposing(false);
            setInlineAllowed(false);
            setDraft(event.currentTarget.value);
          }}
          onKeyDown={onKeyDown}
          onFocus={() => {
            selectPending.current = true;
            setInlineAllowed(false);
            setPopover(null);
            setDraft(active?.url === "about:blank" ? "" : active?.url ?? "");
          }}
          onBlur={() => {
            composition.current = false;
            setComposing(false);
            setDraft(null);
          }}
          onContextMenu={(event) => {
            event.preventDefault();
            void window.oab.shell.popupOmniboxMenu();
          }}
          placeholder="搜索或输入网址"
          spellCheck={false}
        />
        {open ? (
          <div className="suggestions" role="listbox" id={`${ids}-suggestions`} aria-label="地址与搜索建议">
            {suggestions.map((row, index) => (
              <div
                key={`${row.kind}-${row.id ?? row.text}-${index}`}
                className={`suggest-row ${index === selected ? "on" : ""}`}
                role="option"
                id={`${ids}-option-${index}`}
                aria-selected={index === selected}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(row)}
                onMouseEnter={() => { ++requestSeq.current; setSelected(index); }}
              >
                <span className="suggest-icon"><Icon name={row.kind === "history" ? "history" : "search"} /></span>
                <span className="suggest-text">{highlight(row.text, draft ?? "")}</span>
                {row.kind === "history" ? (
                  <button
                    className="suggest-remove"
                    aria-label="Remove from history"
                    title="从历史记录移除（Shift+Backspace）"
                    tabIndex={-1}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={(event) => {
                      event.stopPropagation();
                      void removeRow(row);
                    }}
                  >
                    <Icon name="close" />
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
          aria-pressed={bookmarked}
          disabled={(active?.url ?? "").startsWith("about:") || !active?.url}
          onClick={onToggleBookmark}
        >
          <Icon name="star" filled={bookmarked} />
        </button>
      </div>
      {zoom !== 100 || zoomOpen || zoomFocused ? (
        <button ref={zoomTrigger} onFocus={() => setZoomFocused(true)} onBlur={() => setZoomFocused(false)} className={`nav zoom-chip ${zoomOpen ? "on" : ""}`} onClick={() => setPopover(zoomOpen ? null : { kind: "zoom", context })} title="缩放"
          aria-label={`缩放：${zoom}%`} aria-haspopup="dialog" aria-expanded={zoomOpen} aria-controls={zoomOpen ? `${ids}-zoom` : undefined}>
          {zoom}%
        </button>
      ) : null}
      {siteOpen ? (
        <div className="site-panel" role="dialog" aria-modal="false" aria-label="站点信息" id={`${ids}-site`} ref={sitePanel} tabIndex={-1}>
          <strong>{host || "此页面"}</strong>
          <p className={secure ? "ok" : "warn"}>{secure ? "连接安全" : host ? "此页面不安全（不是 HTTPS）" : "尚未加载页面"}</p>
          <hr />
          <button disabled title="随书签批次提供">网站设置</button>
          <button disabled title="随权限批次提供">Cookie 与网站数据</button>
        </div>
      ) : null}
      {zoomOpen ? (
        <div className="zoom-panel" role="dialog" aria-modal="false" aria-label="页面缩放" id={`${ids}-zoom`} ref={zoomPanel}>
          <button onClick={() => void window.oab.tabs.zoomOut()} aria-label="Zoom out"><Icon name="minus" /></button>
          <button onClick={() => void window.oab.tabs.zoomReset()} aria-label={`重置缩放（当前 ${zoom}%）`}>{zoom}%</button>
          <button onClick={() => void window.oab.tabs.zoomIn()} aria-label="Zoom in"><Icon name="plus" /></button>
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

type IconName = "reload" | "warning" | "history" | "search" | "close" | "star" | "minus" | "plus";

function Icon({ name, filled = false }: { name: IconName; filled?: boolean }) {
  const paths: Record<IconName, React.ReactNode> = {
    reload: <><path d="M13 6a5.2 5.2 0 1 0 .1 4M13 2.5V6H9.5" /></>,
    warning: <><path d="m8 2 6 11H2Z" /><path d="M8 6v3m0 2v.1" /></>,
    history: <><circle cx="8" cy="8" r="5.5" /><path d="M8 4.5V8l2.5 1.5" /></>,
    search: <><circle cx="7" cy="7" r="4.5" /><path d="m10.5 10.5 3 3" /></>,
    close: <path d="m4 4 8 8M12 4l-8 8" />,
    star: <path d="m8 1.8 1.9 3.9 4.3.6-3.1 3 .7 4.3L8 11.6l-3.8 2 .7-4.3-3.1-3 4.3-.6Z" fill={filled ? "currentColor" : "none"} />,
    minus: <path d="M3 8h10" />,
    plus: <path d="M3 8h10M8 3v10" />,
  };
  return <svg width={name === "close" ? undefined : 16} height={name === "close" ? undefined : 16} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{paths[name]}</svg>;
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
