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

**Status:** not started

**Covers stories:** 1, 2, 10, 11

- [ ] A fixture extension using every event, and `sendMessage` with each `deliverAs`. Its session's records pass the rebuild check and the hash check.
- [ ] A transformed input: the request carries the new text, and the record has both.
- [ ] A blocked call: the tool never runs, the model gets the reason, and the `permission` says `how: "extension"`.
- [ ] A changed result is sent changed and recorded with `changedBy`.
- [ ] `session_ending` runs one more turn before `session_end`.
- [ ] A throwing handler leaves a `warning`, and the turn completes.
- [ ] The rebuild check fails on a record edited by hand to drop a message.

## Comments
