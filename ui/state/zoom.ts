/**
 * The page's size in the desktop app: Ctrl and +, − or 0, as in a browser, or Settings → Appearance.
 * The window is the one that zooms, so the layout answers as it does to a narrower window. A browser has
 * its own zoom, so there none of this is offered. The size is saved to the user's settings: the app's
 * address changes at each launch, so the window cannot remember it by itself.
 */
import { signal } from "@preact/signals";
import { stepZoom } from "../../src/zoom.ts";
import { post } from "../api.ts";
import { canPickFolder, tauri } from "./folder-picker.ts";

/** Whether this window's size can be set (the page is in the desktop app). */
export const canZoom = canPickFolder;
export const zoom = signal(1);
/** Why the last size was not kept, for Settings to say. */
export const zoomError = signal("");

const show = (value: number) => tauri()!.invoke("plugin:webview|set_webview_zoom", { value });

let saving: Promise<unknown> = Promise.resolve();
/** Shows the page at `value` and keeps it for the next launch. */
export function setZoom(value: number): void {
  if (value === zoom.value) return;
  zoom.value = value;
  zoomError.value = "";
  // One at a time, so the last size picked is the one shown and saved.
  saving = saving.then(async () => {
    if (zoom.value !== value) return;
    await show(value);
    await post("/api/config", { layer: "user", changes: [value === 1 ? { key: "desktop.zoom", clear: true } : { key: "desktop.zoom", value }] });
  }).catch((error) => { zoomError.value = `This size could not be kept: ${error instanceof Error ? error.message : String(error)}`; });
}

/** Takes the saved size, which the server puts on `<html>`, and listens for the keys. */
export function startZoom(): void {
  if (!canZoom()) return;
  const saved = Number(document.documentElement.dataset.zoom ?? 1);
  if (saved !== 1) {
    zoom.value = saved;
    void show(saved).catch(() => { zoom.value = 1; });
  }
  window.addEventListener("keydown", (event) => {
    if (!event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return;
    // "+" is Shift and "=" on many keyboards. Ctrl+Shift+"-" stays the terminal's undo.
    const next = event.key === "+" || event.key === "=" ? stepZoom(zoom.value, 1)
      : event.key === "-" ? stepZoom(zoom.value, -1)
      : event.key === "0" && !event.shiftKey ? 1 : undefined;
    if (next === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    setZoom(next);
  }, true);
}
