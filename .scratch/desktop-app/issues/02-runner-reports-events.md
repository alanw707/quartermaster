# 02: The session runner reports events instead of printing

**What to build:** The session runner stops writing to stdout and stderr. Everything it prints today (reply text, tool-call lines, permission prompts, the turn usage lines, warnings, the interrupted and failure lines) is sent as a typed event to a listener the client gives it. The command line becomes one such client and turns the events into exactly the text it prints today. This is a prefactor so that `qm serve` can stream the same events to the app.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Covers stories:** 11, 12, 13, 17, 18, 19 (made possible, not yet visible in the app)

- [ ] The runner has no direct writes to `process.stdout`, `process.stderr` or `console`; the permission prompt text also comes through the event listener.
- [ ] Event types cover at least: text delta, tool call, permission asked (with the description the CLI shows), permission decided, turn usage (the `turn_usage` fields and the session total), warning, interrupted, failure line (with the same words as today), turn ended.
- [ ] The command line's stdout and stderr are byte for byte what they were: every existing test passes unchanged.
- [ ] Permission answers still come through a function the client supplies.
- [ ] The event types are exported from one place, so `qm serve` (ticket 04) can serialise them as they are.
