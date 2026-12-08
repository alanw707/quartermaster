# 04: Run sessions from the app

**What to build:** From the page, a developer starts a session by choosing a provider, a model (from the provider's listing, with its context limit), a project folder and a permission level, types messages, watches replies and tool calls stream in, sees each turn's tokens, cost, session total and context share, and ends the session. Several sessions can run at once. Permission prompts and interrupts arrive in ticket 05; until then sessions started from the app run at the level chosen, and a call that would ask is denied with the reason that no one could be asked.

**Blocked by:** 01, 02, 03

**Status:** done

**Covers stories:** 8, 9, 10, 11, 12, 17, 18, 19, 20, 21, 22, 23, 24

- [x] API: list providers and, for one provider, its models and context limits (the same sources as `qm models`); a provider with no credentials returns an error that names the login command.
- [x] API: start a session (provider, model, folder, permission level), which returns its id and record path; the folder must exist.
- [x] API: a running session's event stream, newline-delimited JSON over a streamed response carrying the bearer token, with the events from ticket 02 plus session ended. A stream opened mid-session starts from the next event.
- [x] API: send a message (refused while a turn is running); end a session (recorded with reason `user_exit`).
- [x] When `qm serve` exits, each running session is ended with reason `app_closed`.
- [x] No endpoint changes a running session's model (ADR-0008).
- [x] The page has a new-session form and a live session view: streamed reply text, tool-call lines, the turn usage after each turn, warnings and failure lines in the CLI's words, and an end button. Running sessions appear in the session list and can be switched between.
- [x] Tests through the serve API against the fake providers: a plain reply streamed as events; a tool call at `allow-edits` that writes a file; turn usage and a cost warning as events; a provider error's failure line; two sessions on the same fake provider at once, each record verifying and holding only its own requests; `app_closed` on stdin close; a missing login.
- [x] One Playwright test starts a session from the form and sees a streamed reply and the turn usage.

## Comments

Notes for later tickets.

**Layout.** `src/serve/live-sessions.ts` hosts the running sessions (`LiveSessions` registry, one `LiveSession` per session, each with its own `connect`ed `Connection` and runner `Session`). `src/serve/live-api.ts` has the start / events / messages / end routes; `src/serve/providers-api.ts` the provider and model listing. The page's form and live view are in `ui/live.ts`; `ui/main.ts` now exports `show`, `run`, `conversationItem` and `onLeave` (a hook run when the view is replaced: the live view aborts its stream there). The header has a "New session" link.

**API** (JSON; errors are `{ error, ...details }`):
- `GET /api/providers` → `{ providers: [{ name, login }] }`.
- `GET /api/providers/:name/models` → `{ provider, models: [{ id, name, contextLimit: { tokens, source } | null }] }`. Copilot and Codex from their listings (hidden Codex models left out; Copilot's limit is `max_prompt_tokens` as `connect` uses it), Anthropic from Pi's table. No login → 409 `{ error: "...Run: qm login X", login: "qm login X" }`; another listing failure → 502; unknown provider → 404.
- `POST /api/sessions` `{ provider, model, cwd, permissionLevel }` → 201 `{ id, record, session }`, `session` = `{ id, record, provider, model, cwd, permissionLevel, busy }`. `cwd` must be an absolute existing folder (400). A `GatewayError` naming `Run: qm login X` → 409 with `login`; any other → 400. Nothing is recorded when it is refused.
- `GET /api/sessions/:id/events` → `application/x-ndjson`, one JSON object per line. The first line is `{ type: "stream_opened", session }` (Bun sends no headers until the first chunk, and it tells the client whether a turn runs). Then every `RunnerEvent` from `src/events.ts` as it is, from that moment on (nothing replayed); `turn_usage` also carries `text`, the exact lines `qm run` prints. The last line is `{ type: "session_ended", reason }`, then the stream closes. Not running → 404.
- `POST /api/sessions/:id/messages` `{ text }` → 202 `{ turn: "started" }`; 409 while a turn runs; 400 for no text, or for a `model`/`provider` field (ADR-0008); 404 when not running. The text is trimmed, as the CLI trims a line.
- `POST /api/sessions/:id/end` → 200 `{ id, reason: "user_exit" }`. A running turn is interrupted first (an `interrupt` event is recorded) and waited for.
- `GET /api/sessions` and `/api/sessions/:id` mark a session this core runs as `status: "running"` (new value of `SessionListEntry.status`).

**For ticket 05.** `StartOptions.readAnswer` (and `addLiveRoutes(router, sessions, { readAnswer })`) is the hook: a factory called with the new `LiveSession` that returns the session's `readAnswer(signal)`. Without it, a call that would ask is denied `by: "end_of_input"` and the page prints "(no answer: denied)". Ticket 05 should give each prompt an id (the `toolCallId` is already on `permission_asked`), keep the pending answer in the session, resolve it from an answer endpoint, and pass it in via that factory in `server.ts`'s `apiRouter`. `LiveSession.interrupt()` already wraps `Session.interrupt()` (returns the CLI's outcomes `interrupted` / `already` / `idle`); it only needs a route and a button. `LiveSession.subscribe` is the broadcast; there is no replay buffer, so a prompt waiting when a stream opens is not re-sent; if the page must see it after a reload, add the pending prompt to `stream_opened.session` (built by `liveEntry` in `live-api.ts`).

**For ticket 10.** `app_closed` is done in `startCore`'s `stop()` (`src/serve/server.ts`): `serve()` waits for stdin to close, then `core.stop()` ends every running session with `app_closed` (a running turn is interrupted and recorded first), each stream gets `session_ended`, and only then the server stops; the process exits 0. The shell only has to close the sidecar's stdin and wait for the exit.

**Tests.** `test/serve-live.test.ts` (stream helper `stream(id)` with `until(predicate)`), `test/serve-providers.test.ts`, and a new Playwright test in `test/ui.test.ts`. Running sessions are in the same process as the core, so two sessions in one test need no 1.1 s wait between them.
