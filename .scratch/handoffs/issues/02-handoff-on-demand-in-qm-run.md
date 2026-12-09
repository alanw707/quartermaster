# 02: A Handoff on demand in `qm run`

**What to build:** The tracer bullet. In `qm run`, typing `/handoff` makes the session's own model draft a Handoff in one last turn, using a fixed, versioned drafting instruction. The Handoff is printed, the session ends with reason `handoff`, and `[s]tart · [q]uit` is offered. Start opens a new session on the same provider, model, folder and permission level, whose first message is the Handoff text and nothing else. This ticket builds the three core operations both clients will use: request a Handoff, read a session's Handoff, start a session from a Handoff. Editing, choosing another model, starting later, the automatic trigger and the failure paths come in later tickets.

**Blocked by:** None (can start immediately)

**Status:** done

**Covers stories:** 4 (command line), 7, 8, 9, 10, 11 (in the Exchange data), 12, 16, 17 (start or quit), 20 (default model), 21 (default folder and level), 22

- [x] The drafting instruction is a constant in the core with a version. It asks for text only, in the sections Goal, Done so far, Decisions made, Files involved, Next steps, Open questions.
- [x] `/handoff` at the prompt runs the drafting turn as a normal turn: streamed, costed, warned about, its request recorded and verifiable. Its user message is marked in the record as harness-written, with the instruction's version.
- [x] After the turn the old record gets `handoff` `{ text, drafted: "model", instructionVersion }`, then `session_end` with `EndReason` `"handoff"` (added to the union in `src/events.ts`).
- [x] The Exchange (`src/exchange.ts`) marks the drafting turn's message as "Handoff requested by Quartermaster", not as the user's. The Inspector opens the drafting request like any other.
- [x] `qm run` prints the Handoff and offers `[s]tart · [q]uit`. Quit leaves the old session ended with its Handoff unstarted.
- [x] Start opens a new session (same provider, model, folder, permission level). Its record has `started_from` `{ sessionId, text }` as the first event after the session start, then the Handoff text as the first user message. The old record is not touched.
- [x] The new session's first request, as the fake provider received it, is the system prompt, the tool definitions and the Handoff text only.
- [x] Tests through `qm run` against the fake providers, on at least two wire formats: the drafting turn and its markers; `handoff` and `session_end`; `started_from`; the new session's first request; both sessions' requests rebuild and verify; quitting leaves no new session.

## Comments

**2026-12-08, done.** Tests: `test/handoff.test.ts`, run on Anthropic messages (`anthropic`) and chat completions (`copilot gpt-4.1`). The Exchange marker and the Inspector are checked through `qm serve` on records `qm run` made.

### Where the three core operations live (for 03, 04, 05, 07)

All in `src/handoff.ts`. Both clients call them; nothing about Handoffs lives in `src/cli.ts` except the prompts.

- **Request a Handoff:** `requestHandoff(session: Session): Promise<HandoffRequest>`
  - `HandoffRequest = { ok: true; handoff: Handoff } | { ok: false; reason: "failed" | "interrupted" | "no_text" }`.
  - Runs `session.turn(HANDOFF_INSTRUCTION, marker)`, a normal turn (streamed through `onEvent`, costed, warned about, its request recorded). Then, only on success, it appends `handoff` `{ text, drafted: "model", instructionVersion }` and calls `session.end("handoff")`.
  - On `ok: false` nothing more is recorded and the session stays open. Ticket 05 adds the context-limit case: split `failed` and carry the error. Ticket 03 calls this from the runner's loop after `turn_usage`.
  - Throws if the session has already ended.
- **Read a session's Handoff:**
  - `handoffOf(events: readonly SessionEvent[]): Handoff | undefined` is pure. It throws when the record's `session_start` names an unknown provider or permission level.
  - `readHandoff(sessionId: string): Handoff | undefined` finds the record by id or prefix, using `findRecord`, and throws `ReprintError` for no such session. For `qm run --from` (04) and the serve API (07).
  - `Handoff = { sessionId, text, drafted: "model" | "rules", instructionVersion, provider, model, cwd, permissionLevel, toolOutputCap? }`. Everything after `instructionVersion` is the old session's settings, the defaults for a start.
- **Start from a Handoff:** `startFromHandoff(handoff: Handoff, options: StartFromHandoff): Promise<{ session: Session; firstTurn: Promise<boolean> }>`
  - `StartFromHandoff = { onEvent, readAnswer?, text?, provider?, model?, cwd?, permissionLevel?, toolOutputCap? }`. Each setting left out defaults to the Handoff's; `text` is the edited text (04).
  - It connects (throws `GatewayError`), constructs `Session` with `startedFrom: { sessionId, text }`, which the runner records as `started_from` right after `session_start`, and starts `session.turn(text)` at once.
  - It does **not** yet refuse a second start. Ticket 04 adds the scan for an existing `started_from` here, so `qm serve` (409) gets it too.

### Other pieces later tickets build on

- `HANDOFF_INSTRUCTION` and `HANDOFF_INSTRUCTION_VERSION` (1) in `src/handoff.ts`. Raise the version whenever the text changes.
- The drafting `user_message` carries `{ writtenBy: "quartermaster", purpose: "handoff", instructionVersion }` (type `WrittenByQuartermaster`). `isHandoffRequest(event)` recognises it.
- `Session.turn(text, marker?)` puts the marker on the turn's prompt only. `Session` also gains `lastReply()`, `lastTurnInterrupted`, `ended`, and `end()`, which now writes `session_end` once only.
- `EndReason` gains `"handoff"` (`src/events.ts`).
- Exchange (`src/exchange.ts`): a user item for the drafting message has `requestedBy: "quartermaster"` and `label: "Handoff requested by Quartermaster"` (`HANDOFF_REQUESTED`). The app does not render it yet (07).
- `qm run`:
  - After drafting, it prints the recorded text between `--- Handoff ---` and `---` on stdout, then `[s]tart · [q]uit`. Quit, or input ending, exits without a new session.
  - Ctrl+C handling is stopped once the old session has ended, so Ctrl+C at the choice quits.
  - Ticket 04 adds `[e]dit` in `chooseStart` (`src/cli.ts`).
