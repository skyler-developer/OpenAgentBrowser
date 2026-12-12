// The panel's stroke icons: one path per name, drawn on a 24x24 grid with the current text colour.
import type { ReactNode } from "react";

export const ICON_PATH = {
  new: "M4 5h16v14H4zM12 8v8M8 12h8",
  history: "M3 12a9 9 0 1 0 2.6-6.4L3 8m0-4v4h4m5 0v4l3 2",
  panelLeft: "M3 5.5A1.5 1.5 0 0 1 4.5 4h15A1.5 1.5 0 0 1 21 5.5v13a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5Zm6-1.5v16",
  search: "M16 16l4 4M18 11a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z",
  expand: "M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5",
  collapse: "M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5",
  copy: "M8 8h12v12H8zM4 16V4h12",
  check: "m5 12 4 4L19 6",
  fork: "M6 4v10a5 5 0 0 0 5 5h7m-3-3 3 3-3 3",
  link: "M9 15l6-6M7 17H5a4 4 0 0 1 0-8h4M17 7h2a4 4 0 0 1 0 8h-4",
  page: "M4 5h16v14H4zM4 9h16",
  chat: "M6 5h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-7l-5 4v-4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z",
  local: "M3 5h18v12H3zM8 21h8m-4-4v4",
  down: "m6 9 6 6 6-6",
  up: "m6 15 6-6 6 6",
  terminal: "M12 19h8M4 17l6-6-6-6",
  file: "M6 3h8l4 4v14H6zM14 3v4h4",
  globe: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM3 12h18M12 3a14 14 0 0 1 0 18 14 14 0 0 1 0-18",
  download: "M12 4v11m-5-5 5 5 5-5M4 19h16",
  close: "M6 6l12 12M18 6 6 18",
  send: "M12 19V5m-5 5 5-5 5 5",
  attach: "M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48",
  refresh: "M20 12a8 8 0 1 1-2.34-5.66M20 4v4h-4",
  /** The project header chip in the composer (Tabbit parity). */
  folder: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z",
  /** The token meter in the composer's toolbar. */
  gauge: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm0-9 4.5-4.5",
} as const;

export type PanelIconName = keyof typeof ICON_PATH;

/** One stroke icon; `stop` is the only filled one. */
export function PanelIcon({ name, children }: { name: PanelIconName | "stop"; children?: ReactNode }) {
  return (
    <svg className="panel-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {name === "stop" ? <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none" /> : <path d={ICON_PATH[name]} />}
      {children}
    </svg>
  );
}
