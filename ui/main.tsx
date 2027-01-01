/**
 * The page served by `qm serve`. It only lays out what the API returns; every
 * figure comes from the core. The token arrives in the address's fragment
 * (`#token=...`), is kept in memory, removed from the address bar, and sent
 * as a bearer header on every API request.
 *
 * The page is Preact with @preact/signals:
 * - `state/` holds what the views show: the route (which view), the open
 *   sessions and their event streams, Handoffs and start settings. Views
 *   render it and call its actions; they hold no state of their own beyond
 *   what a form is editing.
 * - `views/` has one component per route; `app.tsx` picks it for the middle
 *   pane, between the sessions sidebar and the drawer (three panes).
 * - `components/` has the pieces several views share, and the panes around
 *   the views: sidebar, tabs, drawer.
 *
 * To add a view: add its route to `state/route.ts`, write its component in
 * `views/` (loading its data with `useLoad`), and add it to `app.tsx`.
 */
import { render } from "preact";
import { tauri } from "./state/folder-picker.ts";
import { takeToken } from "./api.ts";
import { App } from "./app.tsx";
import { currentSessionId, go } from "./state/route.ts";
import { openSessions } from "./state/sessions.ts";
import { shellReady } from "./state/shell-ready.ts";
import { followSessionList } from "./state/session-list.ts";
import { startTelling } from "./state/tell.ts";
import { startZoom } from "./state/zoom.ts";

// The wordmark, New session and the other places (Suggestions, Providers, Settings) are in the sidebar.
render(<App />, document.getElementById("app")!);

if (takeToken()) {
  startZoom();
  startTelling();
  go({ view: tauri() ? "center" : "sessions" });
  // The sidebar's list, kept live for as long as the page is open.
  followSessionList();
  window.addEventListener("keydown", event => {
    // Focus can move from Send to Allow, or from one decision to the next,
    // before keyup. One physical press must never answer a second question.
    if (event.repeat && !event.isComposing && (event.key === "Enter" || event.key === "Escape")) {
      // Keep native text editing, including Shift+Enter in the composer.
      if (event.key === "Enter" && event.target instanceof HTMLTextAreaElement &&
          (!event.target.closest("#composer") || event.shiftKey || event.altKey)) return;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.altKey || event.shiftKey) return;
    if (event.key !== "F5" && !(event.ctrlKey && event.key.toLowerCase() === "r")) return;
    event.preventDefault();
    if (!event.repeat) followSessionList();
  }, true);
  window.addEventListener("qm-refresh", followSessionList);
  // Back from another window, most likely to write: the shell that waited may have been let go meanwhile.
  window.addEventListener("focus", () => shellReady(openSessions.value.get(currentSessionId.value ?? "")?.session.cwd));
} else go({ view: "error", message: "This page needs the address qm serve printed, with its token." });
