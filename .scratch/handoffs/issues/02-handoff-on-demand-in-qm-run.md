# 02: A Handoff on demand in `qm run`

**What to build:** The tracer bullet. In `qm run`, typing `/handoff` makes the session's own model draft a Handoff in one last turn, using a fixed, versioned drafting instruction. The Handoff is printed, the session ends with reason `handoff`, and `[s]tart · [q]uit` is offered. Start opens a new session on the same provider, model, folder and permission level, whose first message is the Handoff text and nothing else. This ticket builds the three core operations both clients will use: request a Handoff, read a session's Handoff, start a session from a Handoff. Editing, choosing another model, starting later, the automatic trigger and the failure paths come in later tickets.

**Blocked by:** None (can start immediately)

**Status:** not started

**Covers stories:** 4 (command line), 7, 8, 9, 10, 11 (in the Exchange data), 12, 16, 17 (start or quit), 20 (default model), 21 (default folder and level), 22

- [ ] The drafting instruction is a constant in the core with a version. It asks for text only, in the sections Goal, Done so far, Decisions made, Files involved, Next steps, Open questions.
- [ ] `/handoff` at the prompt runs the drafting turn as a normal turn: streamed, costed, warned about, its request recorded and verifiable. Its user message is marked in the record as harness-written, with the instruction's version.
- [ ] After the turn the old record gets `handoff` `{ text, drafted: "model", instructionVersion }`, then `session_end` with `EndReason` `"handoff"` (added to the union in `src/events.ts`).
- [ ] The Exchange (`src/exchange.ts`) marks the drafting turn's message as "Handoff requested by Quartermaster", not as the user's. The Inspector opens the drafting request like any other.
- [ ] `qm run` prints the Handoff and offers `[s]tart · [q]uit`. Quit leaves the old session ended with its Handoff unstarted.
- [ ] Start opens a new session (same provider, model, folder, permission level). Its record has `started_from` `{ sessionId, text }` as the first event after the session start, then the Handoff text as the first user message. The old record is not touched.
- [ ] The new session's first request, as the fake provider received it, is the system prompt, the tool definitions and the Handoff text only.
- [ ] Tests through `qm run` against the fake providers, on at least two wire formats: the drafting turn and its markers; `handoff` and `session_end`; `started_from`; the new session's first request; both sessions' requests rebuild and verify; quitting leaves no new session.
