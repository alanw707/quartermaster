# 04: Dialogs

**What to build:**

- `ui.confirm(title, message?)`, `ui.select(title, options)`, `ui.input(title, placeholder?)` and `ui.notify(message, level?)` on the extension API. All but `notify` return a promise of the answer, or `undefined`.
- **`qm serve`:** a `dialog_asked { dialogId, by, kind, title, ... }` stream event, `POST /api/sessions/:id/dialogs/:dialogId { answer }`, and `dialog_answered`. A dialog still open when the session ends answers `undefined`.
- **The app:** a modal in the conversation pane, like the permission prompt; `notify` is a toast.
- **`qm run`:** asks on the terminal (`y/n`, a numbered list, a line).
- **Recorded:** each answered or ended dialog is a `dialog { by, kind, title, options?, answer }` event, and `notify` is a `dialog` with no answer. The Exchange shows them.

**Blocked by:** 01

**Status:** done

**Covers stories:** 12

- [x] A fixture command asks each kind, over HTTP and over `qm run`, and the answers are recorded.
- [x] A dialog open at session end resolves to `undefined`.
- [x] Playwright: the modal answers, and the toast shows.

## Comments

**Where it is**
- **Code:** `src/dialogs.ts` (the broker), `src/dialog-cli.ts` (`qm run`), `src/serve/live-sessions.ts` and `live-api.ts` (`qm serve`), and `ui/components/dialog.tsx` (the modal, the toasts and the Exchange line).
- **Tests:** `test/dialogs.test.ts` covers `qm run`, HTTP, the session's end, a tool's dialog during a turn, and the Exchange. `test/ui-dialogs.test.ts` is the Playwright test, added to `test:ui`.
- **Fixture:** `test/fixtures/extensions/dialogs/ask.ts`, with the `/ask` command and the `check` tool.

**One broker, two clients**
- `SessionExtensions.dialogs` is a `Dialogs`, and each extension gets `qm.ui = dialogs.ui(name)`.
- The runner `attach`es the broker right after `session_start` (or `session_resumed`). Using `ui.*` while the factory runs is an error: the load fails, naming the file.
- Asking emits `dialog_asked` and waits for `Dialogs.answer(id, answer)`. `qm run` calls it from the terminal. `qm serve` calls it from `POST /api/sessions/:id/dialogs/:dialogId { answer }`.
- That route answers 400 for an answer that does not fit, 404 for an unknown dialog, and 409 for one already answered. Leaving out `answer` cancels.

**Recorded**
- A `dialog` event is `{ dialogId, by, kind, title, message? | options | placeholder?, answer?, ended? }`. It is written before `dialog_answered` is emitted and before the extension's promise resolves.
- A cancelled dialog has no `answer`. One the session's end closed has `ended: true`.
- `notify` is recorded as `dialog { by, kind: "notify", title: <message>, level }`. On the stream it is a third event, `notified { by, message, level }`, beside the two the ticket names.

**When the session ends**
- `Session.end` closes the open dialogs first, so their events come before `session_end`. Any later ask answers `undefined`, and nothing is recorded.
- `LiveSession.end` closes them before it waits for the running turn. Otherwise a tool waiting on a dialog would keep the end from finishing.

**Stream**
- `stream_opened.session.dialogs` lists the dialogs waiting. It is present only when at least one is waiting.
- A session with a dialog waiting is `waiting` in the session list, as for a permission prompt. The sidebar still words it "waiting for permission".

**`qm run`**
- Dialogs are asked one at a time, in order, from the session's one `LineReader`: `[y]es · [n]o`, a numbered list (Enter for none), or a line.
- Input ending answers `undefined`.
- A dialog the session's end closes stops its read, so the line stays unread.
- `notify` prints `[name] message` on stderr.

**App**
- The oldest dialog waiting shows as a modal over the middle pane (`#main` is now `position: relative`). Cancel and Escape answer none.
- Notifications are toasts that show for 6 s. An error toast stays until it is clicked.
- The Exchange line is `<by> asked (<kind>): <title> → <answer>`.

**Not here**
- Ticket 03's per-message rebuild check. The tool-dialog test runs today's request rebuild and verification instead.

**Merge notes**
- Ticket 05's terminal steering also reads `qm run`'s `LineReader` during a turn. A tool's dialog asked during a steerable turn would compete with it for lines, so the steering reader should pause while `dialogs.pending` is non-empty.
- Ticket 05 also adds `queue` to `liveEntry`. Mine adds `dialogs` beside it, only when non-empty.
