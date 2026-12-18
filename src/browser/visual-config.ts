/**
 * A visual check's configuration and its validation, apart from the runner
 * (`visual.ts`), so reading settings never loads the browser.
 */
import type { ConsoleEntry } from "./session-browser.ts";

export type Visual = {
  kind: "visual";
  url: string;
  steps?: ({ action: "click"; selector: string } | { action: "type"; selector: string; text: string })[];
  expectText?: string;
  baseline?: string;
  threshold?: number;
  viewport?: { width: number; height: number };
};

export function visualProblem(e: Record<string, unknown>): string | undefined {
  const nonempty = (v: unknown) => typeof v === "string" && v.trim().length > 0;
  if (typeof e.url !== "string" || !URL.canParse(e.url) || !/^https?:\/\//i.test(e.url)) return "needs an HTTP or HTTPS url";
  if (!e.baseline && !e.expectText) return "needs expectText or a PNG baseline";
  if (e.expectText !== undefined && !nonempty(e.expectText)) return "needs nonempty expectText";
  if (e.baseline !== undefined && (typeof e.baseline !== "string" || !/^[\w-][\w.-]*\.png$/i.test(e.baseline))) return "needs a PNG filename under .quartermaster/visual";
  if (e.threshold !== undefined && (!e.baseline || typeof e.threshold !== "number" || !(e.threshold >= 0 && e.threshold <= 1))) return "needs a baseline and a threshold from 0 to 1";
  if (e.steps !== undefined && (!Array.isArray(e.steps) || e.steps.length > 50 || e.steps.some(s => !s || !nonempty(s.selector) ||
    !(s.action === "click" || (s.action === "type" && typeof s.text === "string"))))) return "needs at most 50 click or type steps with selectors";
  const view = e.viewport as Visual["viewport"];
  if (view !== undefined && (!view || ![view.width, view.height].every(n => Number.isInteger(n) && n > 0 && n <= 4096))) return "needs a viewport width and height between 1 and 4096";
  return undefined;
}

/** A screenshot as stored: its SHA-256, its file, and its size in bytes (`tool.ts` stores them). */
export type StoredScreenshot = { sha256: string; path: string; bytes: number };

/** What a visual check saw, kept with its result. */
export type VisualEvidence = {
  actual?: StoredScreenshot;
  expected?: StoredScreenshot;
  difference?: number;
  console: ConsoleEntry[];
  steps: number;
  /** Wall time from the first close request until browser and profile cleanup finish. */
  cleanupMs?: number;
  refused: string[];
};
