/**
 * The look the page shows now (#121). The server stamps the saved
 * appearance on `<html>` when it serves the page; Settings calls `apply`
 * when the user picks something, so the change shows before it is saved.
 */
import { signal } from "@preact/signals";
import { appearanceAttributes, DEFAULT_APPEARANCE, type Appearance } from "../../src/appearance.ts";

const OWNED = ["data-design", "data-mode", "data-density", "data-times", "data-messages", "data-steps", "data-marks", "data-accent"];

/** Whether each step shows its time in a gutter; read by the turn list. */
export const showTimes = signal(typeof document !== "undefined" && document.documentElement.hasAttribute("data-times"));
/** Whether background commands carry a task mark, which then names them in place of "background job #n". */
export const showMarks = signal(typeof document !== "undefined" && document.documentElement.hasAttribute("data-marks"));

/** Puts `a` on the page: the same attributes the server would stamp. */
export function apply(a: Appearance, root: HTMLElement = document.documentElement): void {
  const next = appearanceAttributes(a);
  for (const name of OWNED) if (!(name in next)) root.removeAttribute(name);
  for (const name of [...root.style]) if (name.startsWith("--accent-pick")) root.style.removeProperty(name);
  for (const [name, value] of Object.entries(next)) {
    if (name === "style") for (const part of value.split(";")) { const [k, v] = part.split(":"); root.style.setProperty(k!, v!); }
    else root.setAttribute(name, value);
  }
  showTimes.value = a.times;
  showMarks.value = a.marks !== "none";
}


/** Other windows of this Quartermaster: a look picked in one shows in all of them at once. */
const windows = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("qm-appearance") : undefined;
/**
 * The last look another window picked, which that window saved: an open
 * Settings screen takes it as both what it shows and what the file holds.
 */
export const remoteLook = signal<{ look: Appearance; at: number } | undefined>(undefined);
/** Whether this window's Settings is saving a pick: then it, not a message, decides what the page shows. */
export const savingHere = { value: false };
if (windows) windows.onmessage = (event: MessageEvent<Appearance>) => {
  if (!savingHere.value) apply(event.data);
  remoteLook.value = { look: event.data, at: performance.now() };
};

/** Tells the other open windows to show `a`. */
export function share(a: Appearance): void {
  windows?.postMessage(a);
}

/** The appearance in a Settings view's rows, filled with today's look for any missing. */
export function fromRows(rows: readonly { key: string; value: unknown }[]): Appearance {
  const out: Record<string, unknown> = { ...DEFAULT_APPEARANCE };
  for (const row of rows) if (row.key.startsWith("desktop.appearance.")) out[row.key.slice("desktop.appearance.".length)] = row.value;
  return out as Appearance;
}
