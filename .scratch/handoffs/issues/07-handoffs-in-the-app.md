# 07: Handoffs in the app

**What to build:** The app does everything `qm run` does with Handoffs, through the same core operations. A live session has a Handoff button. When a Handoff is drafted (on demand or automatically) a panel shows it in an editable text area with the provider, model, folder and permission level to start with. Start opens the new session's live view. A past session whose Handoff was never started can be started from its view.

**Blocked by:** 04, 05

**Status:** not started

**Covers stories:** 4 (app), 11 (page), 14, 15, 17, 18, 20, 21, 23, 24, 26

- [ ] Serve API resources for: request a Handoff in a running session; read a session's Handoff (text, how it was drafted, whether and by which session it was started); start a session from a Handoff (edited text, provider, model, folder, permission level). A second start is 409, naming the session already started from it.
- [ ] Stream events for the drafting turn and the Handoff being ready, so the page shows the panel whether the Handoff was asked for or triggered. Auto-continue (ticket 06), once built, shows as the new session opening.
- [ ] The panel: the Handoff text in an editable area, marked rule-built when it is; the model picker with context limits (the same as the new-session form); folder and permission level; start and leave.
- [ ] Drafting failures from ticket 05 show in the panel with the same choices. The interrupt button during drafting leaves the session open.
- [ ] The Exchange shows the drafting turn's message as "Handoff requested by Quartermaster".
- [ ] A past session with an unstarted Handoff shows it and a start button.
- [ ] The serve API is protected like every other resource (token, Host, Origin; ADR-0010), with security tests for the new resources.
- [ ] Tests through the serve API against the fakes: request, read, start with edited text and another model, second start refused, a past session's Handoff started later.
- [ ] One Playwright test: draft a Handoff from the app, edit it, start the new session, see its first reply.
