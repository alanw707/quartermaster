# 05: Permission prompts and interrupts in the app

**What to build:** When a session started from the app asks before a write, edit or command, the page shows the call with allow and deny buttons; the answer goes back to the core, is recorded, and a denied call is reported to the model as denied, exactly as on the command line. An interrupt button stops the running turn: the stream is aborted, a running command is killed, a waiting prompt is denied, and the turn is recorded as interrupted.

**Blocked by:** 04

**Status:** done

**Covers stories:** 13, 14, 15, 16

- [x] The event stream carries `permission asked` with an id and the same description the CLI shows, and `permission decided` once answered.
- [x] API: answer a waiting permission prompt (allow or deny), refused for an unknown or already answered id; the `permission` event in the record is the same as the CLI writes.
- [x] API: interrupt a running turn, with the outcomes the CLI has (interrupted, already, idle); the `interrupt` event is recorded before anything is stopped.
- [x] The page shows the prompt with allow and deny buttons and an interrupt button while a turn runs.
- [x] Tests through the serve API: a write allowed and done; a command denied and the model told it was denied; an interrupt during a streamed reply; an interrupt while a prompt waits; an interrupt during a long shell command that kills it.
- [x] One Playwright test allows a write from the page and sees the tool result.

## Comments

Notes for later tickets.

**API** (in `src/serve/live-api.ts`):
- `POST /api/sessions/:id/permissions/:toolCallId` `{ answer: "allow" | "deny" }` → 200 `{ toolCallId, answer }`. The prompt's id is the `toolCallId` already on `permission_asked`. 400 for any other answer; 404 for an id never asked in this session; 409 for one already decided (answered, or denied by an interrupt). The answer is handed to the runner as `y` / `n`, so the record's `permission` event (`{ toolCallId, name, decision, by: "user" }`) comes from the same code the CLI runs.
- `POST /api/sessions/:id/interrupt` → 200 `{ outcome: "interrupted" | "already" | "idle" }` (`Session.interrupt()`, which records `interrupt` before aborting).
- `stream_opened.session.permission` = `{ toolCallId, name, description }` when a prompt is waiting, so a page opened (or reloaded) after the prompt was asked can still answer it. `liveEntry` builds it.

**Runner.** New `RunnerEvent` `tool_result { toolCallId, name, text, isError }`, sent right after the record's `tool_result` (the spec's "tool result summary"). The CLI prints nothing for it (`printEvent`), so its output is unchanged. `textOf` is now exported from `src/conversation.ts`.

**Live sessions.** `LiveSession` now answers its own prompts: the `readAnswer` factory in `StartOptions` and `LiveRoutesOptions` from ticket 04 is gone, so there is no longer a "no one can be asked" path in `qm serve` (that ticket-04 test became the deny test). A waiting `readAnswer` resolves to undefined on the turn's abort signal, so `decide` records `by: "interrupt"`; ending the session or `app_closed` goes through the same interrupt.

**Page.** `ui/live.ts`: a prompt is shown with its description and Allow / Deny buttons, which disappear on `permission_decided`; an Interrupt button is enabled only while a turn runs; tool results are shown as the conversation view shows them (a `details.result` with the text).

**Tests.** Five API tests at the end of `test/serve-live.test.ts` (the shell one reuses the grandchild-`ping` command from `test/interrupt.test.ts`), and one Playwright test in `test/ui.test.ts`.
