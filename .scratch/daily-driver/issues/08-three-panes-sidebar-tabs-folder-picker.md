# 08: Three panes, the live sidebar, tabs, the folder picker

**What to build:** The app's new layout:
- **a sessions sidebar** grouped by folder, with live status;
- **the conversation;**
- **a drawer** with tabs for Cost, Context, Inspector and Handoff of the current session, which can be toggled.

Several sessions can be open as tabs, whose streams stay connected while open. A new session gets the system folder dialog (Tauri dialog plugin) and recent folders, with a text box in a plain browser. The default provider and model are preselected. An ended session offers **Continue** (ticket 06), or its Handoff when it ended in one.

**Blocked by:** 07

**Status:** todo

**Covers stories:** 27 (app), 31–35

- [ ] `qm serve` adds `GET /api/sessions/events`, an SSE stream of session-list changes: started, status (running, waiting for permission, ended) and ended. The sidebar updates from it, with no polling.
- [ ] Opening a second session keeps the first one's stream. A tab switched back to shows what arrived meanwhile.
- [ ] Recent folders are kept in `~/.quartermaster/` (last 10, by use).
- [ ] The Tauri shell enables the dialog plugin for folder picking only.
- [ ] Playwright tests:
  - the sidebar status changing live;
  - two tabs streaming at once;
  - Continue on an ended session;
  - the Handoff offered on a Handoff-ended one;
  - the drawer's tabs showing the existing views.
