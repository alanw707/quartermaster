# 03: Events, extension messages and the per-message rebuild check

**What to build:** ADR-0013.

- **`on(event, handler)`**, where each event may do only this:
  - `session_start`, `session_end`: notification;
  - `input`: `{ action: "transform", text }` (chained) or `{ action: "handled" }`. The `user_message` keeps `typed` and `changedBy`;
  - `turn_start`, `turn_end`: `turn_end` may append a message;
  - `tool_call`: `{ block: true, reason }`, recorded as `permission` with `how: "extension", by`. Arguments are read-only;
  - `tool_result`: a patch of `content` and `isError`, applied before recording, with `changedBy`;
  - `session_ending`: may run one more turn, given its prompt, before `session_end`.
- **`sendMessage(text, { deliverAs, triggerTurn })`.** `steer` and `followUp` use the queues of ticket 05 (or a minimal queue here if 05 is not merged yet); `nextTurn` goes before the developer's next message. It is recorded as a `user_message` with `by: "<extension>"` and sent with the user role. `triggerTurn` starts a turn when idle.
- **Failures.** A handler that throws is recorded as a `warning` naming the extension, and the session goes on.
- **The rebuild check.** A function that rebuilds a request's message list from the record's message events alone and compares it with the request's message blocks, message by message. `qm request` reports it beside the hash check. Every existing test that makes a record runs it.
- **The Exchange and the Inspector** label extension messages, transformed input (typed versus sent), blocked calls and changed results with the extension's name.

**Blocked by:** 01

**Status:** done

**Covers stories:** 1, 2, 10, 11

- [x] A fixture extension using every event, and `sendMessage` with each `deliverAs`. Its session's records pass the rebuild check and the hash check.
- [x] A transformed input: the request carries the new text, and the record has both.
- [x] A blocked call: the tool never runs, the model gets the reason, and the `permission` says `how: "extension"`.
- [x] A changed result is sent changed and recorded with `changedBy`.
- [x] `session_ending` runs one more turn before `session_end`.
- [x] A throwing handler leaves a `warning`, and the turn completes.
- [x] The rebuild check fails on a record edited by hand to drop a message.

## Comments

- **Done (2026-12-10).** Built test-first. New: `src/rebuild-check.ts` (the check), `src/extension-events.ts` (`on`, `sendMessage`, dispatch and warnings). Tests: `test/rebuild-check.test.ts` and `test/extension-events.test.ts`, with fixtures in `test/fixtures/extensions/events/` (`watcher` uses every event and each `deliverAs`; `throws` fails on purpose) and `test/fixtures/extensions/turn-end-dialog/`.
- **The rebuild check** (`checkMessages(events, index)`, `checkRecord(events)`).
  - It rebuilds the request (it must pass the hash check first), then reads both sides as a sequence of pieces: user text, reply text, a tool call (name and arguments, keys sorted), a tool result (its text). One comparison then serves all four wires, which group the same pieces differently (Anthropic's one user message per batch of results, chat completions' `tool` messages, responses items).
  - The record side follows the two rules Pi applies before every request (`transformMessages`): a reply that ended in an error or was aborted is not sent again, and a tool call with no result is answered "No result provided".
  - Left out: the system prompt and tool definitions (fixed at `session_start`, covered by the hash), images, and reasoning (which a wire may encrypt or drop; reasoning sent back as plain text is matched to the recorded thinking).
  - On success it returns, for each message sent, the `seq`s of the record events it was rebuilt from. The Inspector uses that for its labels.
  - A failure names the request message and the record event, for example "request message 5 holds user text the record does not have".
- **`qm request`** prints the rebuild check's line under the hash line (`Rebuilt: each of request N's M messages follows from the record's message events, one by one.`). Exit code 3 means the hash verifies but the record does not explain the messages. The bytes are still printed, since they are what was sent. Exit code 2 is unchanged.
- **Every test that makes a record runs it.** `sandbox().cleanup()` in `test/harness.ts` runs the hash check and the rebuild check on every record in the sandbox, and throws naming the request. The first full run with it found only tests that damage records on purpose; those call `box.skipRebuildCheck(why)`: `requests.test.ts`, `serve-inspector.test.ts`, `serve-sessions.test.ts` and `rebuild-check.test.ts`. `memory.test.ts`'s stand-in now calls `checkRecord`, and `dialogs.test.ts`'s dialog record test checks it too. The two in-process tests with a home of their own, `steering.test.ts` and `runner-events.test.ts`, call `checkRecords` in their `afterEach`; every other test that sends a request uses a sandbox.
- **Events** (`qm.on`). Handlers are registered only while the factory runs, like tools. They run in load order, and each event takes only its own result shape.
  - `tool_call` runs before the permission decision, so a blocked call is never asked about. It is recorded as `permission { decision: "denied", by: <extension>, how: "extension", reason }`. The model is told `The extension "x" blocked this call: <reason>`.
  - `tool_result` patches before the output cap and before recording, chained. The record's `tool_result` gains `changedBy: string[]`.
  - `tool_call` and `tool_result` handlers get frozen copies of the arguments.
  - **Which name a handler sees for `use_tool`:** the inner tool's name and arguments, with `via: "use_tool"`. A handler that blocks `shell`, or changes `secret`'s result, works however the tool is called. The record still names `use_tool` and `inner`, as before.
  - `input` runs only on a message the developer typed: not a skill command, not a drafting message, not a started session's Handoff. Transforms chain. The `user_message` records `typed` and `changedBy: string[]`. `handled` sends and records nothing, and emits `input_handled`.
  - `turn_start` runs before the loop. `turn_end` runs after `turn_usage` and the warnings, before `turn_ended`; its `{ message }` becomes a `nextTurn` message.
  - `session_start` runs at the end of the `Session` constructor, without being awaited, with `{ continued }`. `session_end` is fired just before `session_end` is written.
  - `session_ending` is `Session.ending(reason)`, which a client calls before `end`. Each extension that returns `{ turn }` gets one turn with that prompt. `qm run` calls it on `/exit` or end of input; `qm serve` calls it on `POST /end`. Both pass `user_exit`. A Handoff, an interrupt or the app closing does not call it.
- **Failures.** A handler that throws, rejects or returns the wrong shape becomes `warning { kind: "extension", by, event, text }`, recorded and emitted. The session goes on as if the handler had returned nothing.
- **`sendMessage(text, { deliverAs, triggerTurn })`.** While a turn of the developer's runs, a `steer` or `followUp` goes to `session.queue.add(text, kind, by)` (ticket 05). `QueuedMessage` gained `by`. It is carried through `deliver` into the `user_message` (`delivery`, `by`) and into `message_delivered.by`.
  - **The rule for no running turn:** a steer or follow-up sent with no turn to take it waits and is delivered as `nextTurn`. The same applies during a drafting turn, or once the queue has closed. It is never refused.
  - `nextTurn` messages wait in the session. They are recorded when the next turn that is not a drafting turn sends them, first, before the recall note and the developer's message, as `user_message { by, delivery: "nextTurn" }`. The runner emits `message_waiting` when one is sent, and `message_delivered` when it goes.
  - `triggerTurn` with no turn running starts a turn through the new `SessionOptions.startTurn` hook. `qm run` chains such turns and holds the next line until they end. `qm serve`'s `LiveSession` tracks it as the session's turn (busy) once none runs. With a turn already running, `triggerTurn` does nothing: the message rides that turn or the next.
  - Default `deliverAs`: `steer` while a turn runs, otherwise `nextTurn`.
  - `sendMessage` throws before the session starts and after it ends.
- **Developer-only behaviour is gated on `by`:** the auto-continue reset on delivery, the CLI's `steering:` line (an extension's reads `[name] message (steer): …`), and memory recall (only `typedByDeveloper` turns recall, so an extension's turn never does). `recordedSettings` now ignores user messages with `by` when it works out whether the developer typed since the session started. Recall notes were affected the same way.
- **`qm run` and dialogs (ticket 04's warning).** The prompt now reads through `nextLine()`. It waits for any extension turn and for the dialogs being asked, and gives way when a dialog is asked while it is already reading: the read is aborted and no line is lost. The test drives stdin line by line, with a dialog asked 300 ms after `turn_end`. It fails without the fix.
- **Labels.**
  - `exchange()` user items gain `by`, `typed`, `changedBy` and `label`: `<ext> (extension, steer|follow-up|next turn)`, `memory (recall)`, `you (skill <name>)`, `you (changed by <ext>)`. `delivery` may be `nextTurn`.
  - Permission items gain `reason`; tool_result items gain `changedBy`.
  - The app's Exchange shows the label, a "typed:" line, `<tool>: blocked by the extension <ext>: <reason>`, and "<tool> result changed by <ext>". Live events are labelled the same way.
  - The Inspector: each `Part` may carry `source`, taken from the record events the rebuild check matched. A user message gets its label; a tool result gets "result changed by <ext>" or "call blocked by <ext>". `Inspection.rebuildCheck { ok, statement }` sits beside `verification`, and `/raw` sends it as `x-qm-rebuild-check`. The view shows the line, the source beside each part, and "from …" on the open part.
- **Shipped types** (`extensions/quartermaster-extension.d.ts`) declare `on`, `sendMessage`, `ExtensionEvents` and `SeenToolCall`. `test/extensions.test.ts`'s assignability check still passes. **GLOSSARY:** a **Rebuild Check** entry.
- **Merge points for ticket 07 (the task list).** Register `on("turn_end")` or `on("tool_call")` as needed. A plan-mode restriction is a `tool_call` block plus a `sendMessage` (ADR-0013's consequence). `sendMessage` from a tool's `execute` during a turn should use `deliverAs: "steer"`.
- **Merge points for ticket 10 (the retrospective).**
  - `session_ending` exists, but runs only on `user_exit`. An "end by Handoff" variant needs a call to `Session.ending` (or a combined drafting turn) in `handoff.ts` / `LiveSession.draft`; neither calls it today.
  - The extra turn's prompt is recorded `by` the extension with `delivery: "nextTurn"`.
  - "Append the five nearest memories as a recorded message" is `sendMessage(text, { deliverAs: "nextTurn" })` before returning `{ turn }`. Waiting messages go first in that turn.
  - Messages waiting when a session ends by Handoff are dropped, never recorded.
- **Files touched that other tickets also touch:**
  - `src/runner.ts`: `turn()` is split into `turn` and a private `run(prompts, marker)`; `checkPermission`; `afterToolCall`; the end of the turn; `end`; `recordedSettings`.
  - `src/events.ts`: `message_delivered.by` and `delivery: "nextTurn"`, plus `message_waiting`, `input_handled` and the `ExtensionBlock` type.
  - `src/cli-output.ts`, `src/cli.ts`, `src/serve/live-sessions.ts` (`Hooks.startTurn`, `end`), `src/exchange.ts`, `src/inspect.ts`, `ui/components/exchange.tsx`, `ui/state/sessions.ts`, `ui/views/inspector.tsx`.
  - `test/harness.ts`: cleanup runs the check.
