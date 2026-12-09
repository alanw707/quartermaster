# 07: Handoffs in the app

**What to build:** The app does everything `qm run` does with Handoffs, through the same core operations. A live session has a Handoff button. When a Handoff is drafted (on demand or automatically) a panel shows it in an editable text area with the provider, model, folder and permission level to start with. Start opens the new session's live view. A past session whose Handoff was never started can be started from its view.

**Blocked by:** 04, 05

**Status:** done

**Covers stories:** 4 (app), 11 (page), 14, 15, 17, 18, 20, 21, 23, 24, 26

- [x] Serve API resources for: request a Handoff in a running session; read a session's Handoff (text, how it was drafted, whether and by which session it was started); start a session from a Handoff (edited text, provider, model, folder, permission level). A second start is 409, naming the session already started from it.
- [x] Stream events for the drafting turn and the Handoff being ready, so the page shows the panel whether the Handoff was asked for or triggered. Auto-continue (ticket 06), once built, shows as the new session opening.
- [x] The panel: the Handoff text in an editable area, marked rule-built when it is; the model picker with context limits (the same as the new-session form); folder and permission level; start and leave.
- [x] Drafting failures from ticket 05 show in the panel with the same choices. The interrupt button during drafting leaves the session open.
- [x] The Exchange shows the drafting turn's message as "Handoff requested by Quartermaster".
- [x] A past session with an unstarted Handoff shows it and a start button.
- [x] The serve API is protected like every other resource (token, Host, Origin; ADR-0010), with security tests for the new resources.
- [x] Tests through the serve API against the fakes: request, read, start with edited text and another model, second start refused, a past session's Handoff started later.
- [x] One Playwright test: draft a Handoff from the app, edit it, start the new session, see its first reply.

## Comments

**2026-12-09, done.** Tests: `test/serve-handoff.test.ts` (serve API against the fake Anthropic provider), `test/live-auto-continue.test.ts` (the ticket-06 seam, in-process), and three Playwright tests in `test/ui.test.ts`: draft, edit, start on another model and see the first reply; a drafting failure's choices; a past session's unstarted Handoff started from its view.

### Serve API (`src/serve/handoff-api.ts`)

- `POST /api/sessions/:id/handoff`: ask a running session for its Handoff (also the retry after a failure). Answers 202 `{ handoff: "drafting" }`, 404 when the session is not running, 409 while a turn runs.
- `POST /api/sessions/:id/handoff/rules`: the Handoff built by fixed rules. Answers 200 `{ handoff }`, or 409 unless a drafting failure (`failed` or `no_text`) waits for that choice. Sending a message lets the choice lapse, as in `qm run`.
- `GET /api/sessions/:id/handoff`: answers `{ handoff: HandoffView | null, pending? }`.
  - `HandoffView` is the core's `Handoff` plus `startedSessionId` (from `startedFromHandoffOf`, or null).
  - `pending` is a running session's `{ state: "drafting" }`, or `{ state: "failed", reason, error? }`.
  - A record naming an unknown provider or level is 422.
- `POST /api/sessions/:id/handoff/start` `{ text?, provider?, model?, cwd?, permissionLevel? }`: each field left out is the old session's. Answers 201 `{ id, record, session }` with the first turn running.
  - 404: the session has no Handoff.
  - 400: a bad setting, empty text, or another provider with no model.
  - 409 `{ startedSessionId }`: `HandoffAlreadyStarted`.
  - 409 `{ login }`: no login.
  - The text is trimmed at both ends. Folders must be full paths, as in `POST /api/sessions`; `qm run` resolves relative ones.
- The checks are shared with `POST /api/sessions` (`checkSettings`, `reachProvider` in `live-api.ts`).
- The core does not check the model against the provider's listing. `connect` refuses what the provider refuses, as for `POST /api/sessions`; `qm run` checks the listing in its prompt.

### Stream (`src/serve/live-sessions.ts`, `HandoffEvent`)

Handoff events go as they are, with no `cli`:

- `handoff_drafting` `{ label: "Handoff requested by Quartermaster", text, trigger? }`. `trigger` is `describeTrigger`'s text when the automatic trigger asked.
- `handoff_not_drafted` `{ reason: "failed", error }` or `{ reason: "no_text" | "interrupted" }`. The session stays open.
- `handoff_ready` `{ handoff: HandoffView, contextLimit? }`. Then `session_ended` `"handoff"`.
- `handoff_started` `{ startedSessionId, auto: true }`, from auto-continue only, before `session_ended`.

Other details:

- The automatic trigger is checked after each turn, in `LiveSession.afterTurn`, as `qm run` checks `handoffDue`. That includes the first turn of a session started from a Handoff.
- `stream_opened` now also carries `exchange`: the exchange so far, read in the same step as the subscription, so the page misses nothing between fetching the view and opening the stream. A session started from a Handoff is already in its first turn when the page opens it.
- `stream_opened.session.pendingHandoff` is the pending state.
- `LiveSessions.startFromHandoff` wraps the core's `startFromHandoff`. The runner session is built by the core, so events reach the live session through a relay. A permission prompt asked before the relay is set waits for it rather than being denied.

### For ticket 06 (auto-continue)

**Connected 2026-12-09 on `milestone-3-handoffs`.** `LiveSession.draft` reads `session.autoContinueDecision` before drafting an automatic Handoff. With no hook, `LiveSessions` uses `followDecision`, so `qm serve` needs no wiring: `start` starts at once with `autoContinueCount`; `limit` sends `auto_continue_stopped` `{ limit, text }`, in `qm run`'s words (`describeAutoContinueStop`), which the page shows beside the waiting Handoff; `wait` waits. The hook now also gets the decision. A typed message resets the count through `session.turn`. Tests: `test/live-auto-continue.test.ts`. The notes below are as ticket 07 left them.

The serve side has a seam: `new LiveSessions({ autoContinue })` with `AutoContinue = (handoff, trigger) => HandoffChoices | undefined`.

- It is called only after an automatic Handoff, and not when the developer ended the session during drafting.
- It returns `{}` to start on the old settings, or `undefined` to wait.
- The page follows `handoff_started` into the new session's live view.
- `server.ts`'s `apiRouter` does not pass a hook yet (`new LiveSessions()`).
- What 06 needs to plug in:
  - build the hook from `loadHandoffSettings()` (`autoContinue`, `autoContinueLimit`);
  - read the count from the old session (its `started_from.autoContinueCount`, reset when the developer types a message; `LiveSession.send` is where a typed message arrives);
  - return the choices with the new count. `HandoffChoices` is `StartFromHandoff` without the hooks, so any field 06 adds there passes through.
- ~~Not covered: reply text streamed by an auto-continued session's first turn before the page subscribes.~~ Closed 2026-12-09: `stream_opened` carries `replying`, the reply streamed so far and not yet recorded (`Session.replyInProgress`, cleared when its `assistant_message` is recorded); the page starts the reply with it and the deltas add to it. Test in `test/serve-live.test.ts`.

### Page

- `ui/handoff.ts`: `handoffPanel` holds the editable text (label "Handoff text"), "(rule-built)" in the heading with a note, and the same provider, model (with limits), folder and permission fields as the new-session form (`settingsFields` in `ui/live.ts`). It has Start new session and Leave buttons. `draftingChoices` offers Retry drafting and Build by fixed rules. `handoffSection` is the past-session view: the panel, or "This Handoff started session X".
- Live view: a "Hand off" button. The drafting message shows under "Handoff requested by Quartermaster" (also in the past-session Exchange, `exchangeItem`), and Interrupt stays available while drafting.
