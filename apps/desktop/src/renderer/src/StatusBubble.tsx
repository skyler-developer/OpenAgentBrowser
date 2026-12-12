// The link under the pointer, drawn as Chrome's status bubble in a native view of its own (the main
// process places that view, see main/status-bubble.ts). This component keeps Chrome's timing: the
// bubble appears 80 ms after a link is hovered and fades in over 120 ms, lingers 250 ms after the
// pointer leaves the link and fades out over 200 ms, and a URL too long for its standard width (a
// third of the page) expands to show more after 1.6 s. Long URLs are elided in the middle, keeping the
// origin and the last path segment, as Chrome does. The component measures its text and tells the main
// process the size the view needs, so the view never covers more of the page than the bubble paints.

import { useEffect, useRef, useState } from "react";
import type { StatusBubbleLimits, StatusBubbleStyle } from "../../shared/ipc";

const SHOW_DELAY_MS = 80;
const HIDE_DELAY_MS = 250;
const FADE_OUT_MS = 200;
const EXPAND_HOVER_MS = 1600;
/** The ring and padding around the text on each side; with the text this is the view's width. */
const CHROME = 13;

/** `waiting`: sized but not yet fading in; `leaving`: still shown, the hide delay running. */
type Phase = "hidden" | "waiting" | "shown" | "leaving" | "fading";
type Timer = ReturnType<typeof setTimeout> | null;

/** Trims a URL to `maxWidth` by cutting its path in the middle, keeping the origin and the last segment. */
function elideUrl(url: string, maxWidth: number, measure: (text: string) => number): string {
  if (measure(url) <= maxWidth) return url;
  const ellipsis = "…";
  // The origin ends at the first "/" after "//"; a URL without a path has nothing to cut in the middle.
  const pathStart = url.indexOf("/", url.indexOf("//") + 2);
  const lastSlash = url.lastIndexOf("/");
  const head = pathStart < 0 ? url.length : pathStart;
  const tailStart = lastSlash > pathStart && pathStart >= 0 ? lastSlash : url.length;
  const candidate = (keep: number) => url.slice(0, keep) + ellipsis + url.slice(tailStart);
  if (tailStart > head && measure(candidate(head)) <= maxWidth) {
    let low = head;
    let high = tailStart;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (measure(candidate(mid)) <= maxWidth) low = mid;
      else high = mid - 1;
    }
    return candidate(low);
  }
  // Even the last segment does not fit: keep the start of the URL.
  let low = 0;
  let high = url.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (measure(url.slice(0, mid) + ellipsis) <= maxWidth) low = mid;
    else high = mid - 1;
  }
  return url.slice(0, low) + ellipsis;
}

export function StatusBubble() {
  const bubble = window.piBrowserStatusBubble;
  if (!bubble) throw new Error("missing status bubble bridge");
  const ruler = useRef<HTMLSpanElement>(null);
  const context = useRef<CanvasRenderingContext2D | null>(null);
  const [text, setText] = useState("");
  const [phase, setPhase] = useState<Phase>("hidden");
  const [style, setStyle] = useState<StatusBubbleStyle>("standard");
  const current = useRef({ url: "", limits: { standard: 0, max: 0 } as StatusBubbleLimits, expanded: false, phase: "hidden" as Phase });
  const showTimer = useRef<Timer>(null);
  const hideTimer = useRef<Timer>(null);
  const fadeTimer = useRef<Timer>(null);
  const expandTimer = useRef<Timer>(null);

  const measure = (value: string): number => {
    const font = getComputedStyle(ruler.current!);
    const ctx = context.current ?? (context.current = document.createElement("canvas").getContext("2d"));
    ctx!.font = `${font.fontSize} ${font.fontFamily}`;
    return ctx!.measureText(value).width;
  };

  const clear = (timer: { current: Timer }) => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  };

  /** Sizes the bubble for the current URL at the current width limit and reports the size. */
  const fit = () => {
    const state = current.current;
    const limit = Math.max(0, (state.expanded ? state.limits.max : Math.min(state.limits.standard, state.limits.max)) - CHROME);
    const value = elideUrl(state.url, limit, measure);
    setText(value);
    // The ruler's text is set here, before React renders, so the height is the new text's already.
    ruler.current!.textContent = value;
    // One row taller than the text box: the ring's bottom row, which the window edge clips.
    bubble.resize(Math.ceil(measure(value)) + CHROME, ruler.current!.offsetHeight + 6, state.expanded);
    return value;
  };

  const moveTo = (next: Phase) => {
    current.current.phase = next;
    setPhase(next);
  };

  const hidden = () => {
    clear(showTimer);
    clear(hideTimer);
    clear(fadeTimer);
    clear(expandTimer);
    current.current.expanded = false;
    setText("");
    moveTo("hidden");
    bubble.hidden();
  };

  /** A link is under the pointer: fit the text, and show or keep showing the bubble. */
  const show = () => {
    clear(hideTimer);
    clear(fadeTimer);
    clear(expandTimer);
    const state = current.current;
    const value = fit();
    // Hidden or still waiting to fade in: the hover starts over with a fresh show delay.
    if (state.phase === "hidden" || state.phase === "waiting") {
      moveTo("waiting");
      clear(showTimer);
      showTimer.current = setTimeout(() => {
        showTimer.current = null;
        moveTo("shown");
      }, SHOW_DELAY_MS);
    } else {
      moveTo("shown");
    }
    if (!state.expanded && value !== state.url) {
      expandTimer.current = setTimeout(() => {
        expandTimer.current = null;
        state.expanded = true;
        fit();
      }, EXPAND_HOVER_MS);
    }
  };

  /** The pointer left the link: linger, then fade out. */
  const leave = () => {
    clear(showTimer);
    clear(expandTimer);
    const state = current.current;
    if (state.phase === "hidden" || state.phase === "waiting" || state.phase === "fading") {
      if (state.phase === "waiting") hidden();
      return;
    }
    moveTo("leaving");
    hideTimer.current = setTimeout(() => {
      hideTimer.current = null;
      moveTo("fading");
      const duration = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : FADE_OUT_MS;
      fadeTimer.current = setTimeout(() => {
        fadeTimer.current = null;
        hidden();
      }, duration);
    }, HIDE_DELAY_MS);
  };

  useEffect(() => {
    const offUrl = bubble.onUrl((url, limits) => {
      current.current.limits = limits;
      if (!url) {
        if (current.current.url) {
          current.current.url = "";
          leave();
        }
        return;
      }
      const same = url === current.current.url;
      current.current.url = url;
      // The same URL with new limits (the page area resized) only re-fits the text.
      if (same && current.current.phase !== "hidden") {
        fit();
        return;
      }
      show();
    });
    const offStyle = bubble.onStyle(setStyle);
    const offHide = bubble.onHide(hidden);
    // The pointer over this view is one the page cannot report; the main process slides the bubble away.
    const onPointerMove = (event: PointerEvent) => bubble.pointer(event.clientX, event.clientY);
    document.addEventListener("pointermove", onPointerMove);
    bubble.ready();
    return () => {
      offUrl();
      offStyle();
      offHide();
      document.removeEventListener("pointermove", onPointerMove);
      // Unmounting (also between StrictMode's two mounts) must leave no timer to show a bubble later.
      for (const timer of [showTimer, hideTimer, fadeTimer, expandTimer]) clear(timer);
    };
    // The handlers close over refs only; the bridge is fixed for the view's lifetime.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <>
      {/* Stretches with the text, unlike the bubble, which stretches with its view. */}
      <span ref={ruler} className="status-bubble-ruler" aria-hidden="true">{text}</span>
      <output className="status-bubble" data-phase={phase} data-style={style} role="status">
        {text}
      </output>
    </>
  );
}
