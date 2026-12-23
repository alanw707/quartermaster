/** The sizes the desktop app can show its page at (`desktop.zoom`), 1 being Windows' own: Ctrl and +, − or 0, or Settings → Appearance. */
export const ZOOMS = [0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2] as const;

/** The next size up or down from `now`; `now` itself at either end. */
export function stepZoom(now: number, by: 1 | -1): number {
  return by > 0 ? ZOOMS.find((z) => z > now) ?? now : ZOOMS.findLast((z) => z < now) ?? now;
}
