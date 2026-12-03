// Width limits for the new-tab history column, shared by the main process (clamp + persist) and
// the renderer (drag handle). The column never shows a horizontal scrollbar: titles ellipsize.
export const HISTORY_COLUMN_WIDTH = { min: 240, max: 480, default: 300 } as const;

/** Accepts any stored or wire value; anything that is not a finite number falls back to the default. */
export function clampHistoryColumnWidth(value: unknown): number {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? Math.max(HISTORY_COLUMN_WIDTH.min, Math.min(HISTORY_COLUMN_WIDTH.max, Math.round(number))) : HISTORY_COLUMN_WIDTH.default;
}
