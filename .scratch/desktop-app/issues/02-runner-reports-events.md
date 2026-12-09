# 02: The session runner reports events instead of printing

**What to build:** The session runner stops writing to stdout and stderr. Everything it prints today (reply text, tool-call lines, permission prompts, the turn usage lines, warnings, the interrupted and failure lines) is sent as a typed event to a listener the client gives it. The command line becomes one such client and turns the events into exactly the text it prints today. This is a prefactor so that `qm serve` can stream the same events to the app.

**Blocked by:** None (can start immediately)

**Status:** done

**Covers stories:** 11, 12, 13, 17, 18, 19 (made possible, not yet visible in the app)

- [x] The runner has no direct writes to `process.stdout`, `process.stderr` or `console`; the permission prompt text also comes through the event listener.
- [x] Event types cover at least: text delta, tool call, permission asked (with the description the CLI shows), permission decided, turn usage (the `turn_usage` fields and the session total), warning, interrupted, failure line (with the same words as today), turn ended.
- [x] The command line's stdout and stderr are byte for byte what they were: every existing test passes unchanged.
- [x] Permission answers still come through a function the client supplies.
- [x] The event types are exported from one place, so `qm serve` (ticket 04) can serialise them as they are.

## Comments

- The event types are in `src/events.ts`: `RunnerEvent` (a union keyed on `type`) and `RunnerEventListener`. Every field is plain JSON, so `qm serve` can send them as they are.
  - `text_delta {text}`; `tool_call {toolCallId, name, arguments}`
  - `permission_asked {toolCallId, name, arguments, description}`; the answer still comes through `SessionOptions.readAnswer`.
  - `permission_decided {toolCallId, name, decision, by}`, sent for every recorded decision, including ones the level allowed (`by: "level"`).
  - `retry {text}`: the line printed when a failed request is sent again (the runner passes AttemptLog a print function; retry.ts is unchanged).
  - `turn_usage {usage: TurnUsage, total: SessionTotal}`; `warning {warning: Warning}` (`warning.text` is the printed line)
  - `interrupted {turn}`; `failure {text}`, where `text` is the full line, "qm: " included.
  - `turn_ended {turn, ok, interrupted}`, which is always the turn's last event.
- `SessionOptions.write` is gone. Use `onEvent: RunnerEventListener` instead. `permissions.decide` now takes `ask(description)` instead of `write`, and it no longer prints the "(no answer: denied)" or "(interrupted: denied)" lines. The client prints them from `permission_decided`.
- The command line's printing is `printEvent` in `src/cli-output.ts`. It prints the newline that ends the reply when it gets `turn_usage`, which is the first event after the reply.
- `test/runner-events.test.ts` drives the runner in-process against the fake provider. Use it as a model for testing `qm serve`.
