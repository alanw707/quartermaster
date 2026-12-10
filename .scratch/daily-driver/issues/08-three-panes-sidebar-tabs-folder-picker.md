# 08: Three panes, the live sidebar, tabs, the folder picker

**What to build:** The app's new layout:
- **a sessions sidebar** grouped by folder, with live status;
- **the conversation;**
- **a drawer** with tabs for Cost, Context, Inspector and Handoff of the current session, which can be toggled.

Several sessions can be open as tabs, whose streams stay connected while open. A new session gets the system folder dialog (Tauri dialog plugin) and recent folders, with a text box in a plain browser. The default provider and model are preselected. An ended session offers **Continue** (ticket 06), or its Handoff when it ended in one.

**Blocked by:** 07

**Status:** done

**Covers stories:** 27 (app), 31–35

- [x] `qm serve` adds `GET /api/sessions/events`, an SSE stream of session-list changes: started, status (running, waiting for permission, ended) and ended. The sidebar updates from it, with no polling.
- [x] Opening a second session keeps the first one's stream. A tab switched back to shows what arrived meanwhile.
- [x] Recent folders are kept in `~/.quartermaster/` (last 10, by use).
- [x] The Tauri shell enables the dialog plugin for folder picking only.
- [x] Playwright tests:
  - the sidebar status changing live;
  - two tabs streaming at once;
  - Continue on an ended session;
  - the Handoff offered on a Handoff-ended one;
  - the drawer's tabs showing the existing views.

## Comments

**2026-12-09, done.** All 13 tests of `test/ui.test.ts` pass unchanged (no selector moved). New: `test/ui-layout.test.ts` (7 Playwright tests: the five the ticket lists, plus the new-session form's defaults, recent folders and dialog, and the plain-browser fallback) and `test/serve-session-events.test.ts` (4 tests over HTTP). `bun run test:ui` runs both page files.

### What was built, where

**Core (`qm serve`).**
- `src/serve/session-events-api.ts`: `GET /api/sessions/events`, registered *before* `addSessionRoutes` so "events" is never read as a session id.
- `src/serve/start-api.ts`: `GET /api/folders/recent` and `GET /api/start-defaults`.
- `src/recent-folders.ts`: the recent-folders file.
- `src/serve/live-sessions.ts`: `LiveSessions.watch(listener)` tells `LiveChange`s (`started`, `status`, `ended`). Every live session now goes through one `register()` (start, start from a Handoff, continue), which also counts its folder as used. `LiveSession` calls `owner.changed(this)` when a turn starts or ends and when a prompt is asked or decided; a status is told only when it differs from the last told. `forget(live, reason)` tells `ended`. `liveStatus(live)` is exported.
- `src/serve/sessions-api.ts`: list entries of sessions this core runs carry `live` (`ServedListEntry`); `withStatus` is exported.

**Page (`ui/`).**
- `app.tsx`: three panes. `<Sidebar/>` | `<main id="main">` (the `<TabBar/>` over `<div id="view">`, the routed view) | `<Drawer/>` when open. `index.html`'s `<main id="app">` became `<div id="app">`; the header and its three links are unchanged.
- `components/sidebar.tsx`, `components/tabs.tsx`, `components/drawer.tsx`, `components/continue-offer.tsx`.
- `state/session-list.ts` (the sidebar's list and its stream), `state/drawer.ts` (open/tab, kept in localStorage), `state/folder-picker.ts` (the Tauri dialog).
- `state/sessions.ts`: tabs (see below), `continueSession`, `closeTab`, `LiveSession.endReason`.
- `state/route.ts`: `currentSessionId` (computed: the id in the route, if any).
- `state/start-settings.ts` and `components/start-fields.tsx`: defaults, recent folders, the dialog button.
- Small, backwards-compatible hooks for the drawer: `RequestsSection`'s optional `open(n)`, `ContextView`'s `embedded`, `CostTable` pulled out of `SessionView`, and a `LoadFailure` context that `useLoad` consults (a drawer view that fails to load says so in the drawer instead of replacing the middle pane).
- `api.ts`: `serverEvents(path, onEvent, signal)`, a fetch-based SSE reader (EventSource cannot send the bearer header).
- Ticket 09's ground (`components/exchange.tsx`, `Log`/`Entry` in `views/live.tsx`) is untouched: the only change in `live.tsx` is `LiveView` (opening) and one `<ContinueOffer/>` line under the composer.

**Tauri shell.** `tauri-plugin-dialog = "2"` in `Cargo.toml`, `.plugin(tauri_plugin_dialog::init())` in `main.rs`, and `app/src-tauri/capabilities/folder-picker.json`: window `main`, remote URLs `http://127.0.0.1:*/*` (the core's port is chosen at launch), permission `dialog:allow-open` only. The page calls `__TAURI_INTERNALS__.invoke("plugin:dialog|open", { options: { directory: true, multiple: false, title, defaultPath? } })`, so `withGlobalTauri` stays off. The shell plugin still grants the page nothing.

**What was checked locally:** `cargo check` in `app/src-tauri` passes. It ran with a placeholder sidecar, since `tauri-build` checks that the sidecar exists. The check compiles the plugin, and `generate_context!` validates the capability file and its permission identifier. `Cargo.lock` now includes `tauri-plugin-dialog` 2.9.0.

**Not checked locally:** `bun run build:app` was not run, and the dialog was not opened in the installed window. That is for ticket 13's click-through. Two things to watch there: that `__TAURI_INTERNALS__` is present on the core's page, and that the remote pattern matches its random port.

### The new serve routes

All under the existing token and Host/Origin checks.

- `GET /api/sessions/events`: `text/event-stream`, one `data: <json>` per event, `\n\n` apart:
  - `{ type: "snapshot", sessions }`: first; `sessions` exactly as `GET /api/sessions` gives them (newest first);
  - `{ type: "started", session }`: a session this core started, continued (same id, `continued: n`) or started from a Handoff; `session` is a list entry with `status: "running"` and `live`;
  - `{ type: "status", id, status: "running" | "waiting", busy }`: `waiting` while a permission prompt waits; `busy` while a turn (or a drafting turn) runs;
  - `{ type: "ended", id, reason, session }`: `session` is the list entry read from the record (`status: "ended"`, `endReason`).

  The snapshot and the subscription are taken in one synchronous step, so nothing falls between them. Sessions run by another process (`qm run`) appear in the snapshot only.
- `GET /api/sessions` (and the chain's entries): a session this core runs now also has `live: { status, busy }`.
- `GET /api/folders/recent` → `{ folders: string[] }`: most recent first, at most 10, folders that no longer exist left out.
- `GET /api/start-defaults[?cwd=<full path>]` → `{ provider: string | null, model: string | null, permissionLevel, sources: { provider, model, permissionLevel } }` from `loadSettings(cwd)`; with an existing `cwd` the project layer applies. A broken config answers 400 `{ error, file }` (the router's `ConfigError` rule).

### Tabs and open sessions (for tickets 10–12)

- **The open sessions are the tabs.** `openSessions` (`state/sessions.ts`) is the one map, in tab order.
- `{ view: "live", id }` shows that tab. `LiveView` calls `openSession(id)`, which adds the tab and follows the stream if the session is running, and renders `openSessions.value.get(id)`. It no longer closes anything on unmount: a hidden tab keeps its stream, and its signals (`entries`, `busy`, `draft`, …) keep filling.
- Only the shown tab's `<Live/>` is rendered. So ids like `#live`, `#composer` and `.facts` stay unique, as the tests need. Per-tab UI state that must survive switching belongs on `LiveSession` as a signal (as `draft` does); ticket 10's history and completion state should go there too.
- `closeTab(id)` closes the stream and shows the neighbouring tab, or the list after the last. The session keeps running in the core, and the sidebar still shows it.
- `continueSession(id)` posts `/continue`, builds a fresh `LiveSession` from the record, swaps it into the same tab position (closing the old one's stream), follows it and shows the tab. Refusals throw with the core's message; `ContinueOffer` shows it.
- `LiveSession.endReason`: why it ended, whether while open (`ended` signal) or before (`session.endReason`).
- **Where a session stands**, for any view: `entryOf(id)` and `statusWords(entry)` in `state/session-list.ts`. `changesOf` counts changes per session id; the drawer keys its loads on it, so it reloads after each turn without polling. Ticket 12's network log, or anything else that grows with a session, can key on it the same way.
- The current session (for the drawer, or anything per-session) is `currentSessionId` in `state/route.ts`.
- New screens (Providers, Settings) are routes as before: add to `Route`, `app.tsx`, `views/`. They render in the middle pane with the tabs still above. Ticket 11 can send its 409 "log in" links there with `go(...)`.

### Decisions

- **Status words.** The ticket names running, waiting for permission and ended. The stream carries `status` plus `busy`, and the sidebar and tabs say:
  - `running` (a turn runs);
  - `idle` (live, waiting for a message);
  - `waiting for permission` (marked in the warning colour);
  - `ended (<reason>)`, with ", Handoff not started" when the snapshot knows it;
  - `interrupted` (no end recorded).
- **What opens a tab.** A session this core runs opens in a tab (from the sidebar, the list, a Handoff start, auto-continue). An ended one opens its past-session view, which keeps all it had (cost, chain, requests, Handoff) and now offers Continue. A tab whose session ends stays open, showing the end and offering Continue in place.
- **Continue vs Handoff.** `ContinueOffer` shows Continue for any recorded end except `handoff`. For `handoff` it says the session goes on through its Handoff, and the Handoff panel (already in the past view, or in the tab once drafted, or in the drawer's Handoff tab) is the way on. A record with no end (`interrupted`) offers nothing, since the core would refuse it as `running`.
- **Recent folders are counted by `qm serve` only**: a session started, continued or started from a Handoff there. `qm run` does not write the file. It is the app's list, and touching the runner would collide with the parallel tickets. The file is `~/.quartermaster/recent-folders.json`, `{ "folders": [...] }`. It is written through a temporary file and a rename. Paths are matched case-insensitively on Windows, so a folder named in other letters moves to the front once. A failed write is logged, never fails the session.
- **Defaults.** The new-session form preselects the settings' provider, model and permission level (`ask`/`allow-edits` only) as it opens (user layer). When a folder is *picked* (the dialog or a recent folder; not while typing), the project's defaults are applied. A field changed by hand is never moved again. The Handoff panel keeps the old session's settings and does not follow the settings.
- **The folder dialog** shows only when `__TAURI_INTERNALS__` is there; a plain browser gets the text box and the recent folders. The Playwright test fakes `__TAURI_INTERNALS__` to check the page's side (the command and options it sends and what it does with the answer). The real dialog is for ticket 13's manual check.
- **The drawer** holds the existing views, not copies:
  - Cost: `CostTable`, as `#drawer-cost`, so it never clashes with the past view's `#cost`;
  - Context: `ContextView` embedded;
  - Inspector: `RequestsSection`, a request opening `InspectorScreen` in the drawer, with "All requests" back;
  - Handoff: `HandoffStarted`, `HandoffPanel` or "No Handoff in this session yet.".

  It is closed by default, and its open state and tab are kept in localStorage. With the drawer open on Context while the middle pane also shows the context view, its tables' ids appear twice; harmless, and left.
- **The header** (`Quartermaster`, `New session`, `Suggestions`) stays in `index.html`, because tests click its links. The sidebar adds "+ New". New controls avoid names the tests match by substring (`Start`, `Show`, `Send`, …): the drawer toggle is "Drawer", tabs use `role="tab"`, and close buttons are "Close tab <id>".
- **The SSE reader reconnects** after 2 s when the stream drops, and the next snapshot replaces the list.
