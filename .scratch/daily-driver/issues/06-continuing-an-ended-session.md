# 06: Continuing an ended session

**What to build:** A session that ended for any reason but `handoff` can be continued.
- The core reopens its record and rebuilds the conversation from it.
- It appends `session_resumed` and runs on with the **recorded** model, prompt texts, tools and permission level. The provider connection is made fresh.
- The record is never rewritten (ADR-0003).
- It is exposed as `qm run --continue <session>` and a `qm serve` route. The app's button comes in ticket 08.

**Blocked by:** None (can start immediately)

**Status:** done

**Covers stories:** 27–30

- [x] `session_resumed` `{ time }` follows the last `session_end`. Readers treat a session as running again until its next `session_end`.
- [x] The continued session's next request has the same prefix as its last request before the end, so the provider's cache still applies. Check the bytes with the fake provider.
- [x] A session ended by `handoff` refuses, naming its Handoff (`qm run --from` / the start-from-Handoff route). An unknown or running session refuses clearly.
- [x] Two continues at once: only one wins, using the same claim mechanism as Handoff starts (`src/handoff-claim.ts`).
- [x] The Exchange shows a "continued" marker at the break. Cost per session sums across the break.
- [x] `POST /api/sessions/:id/continue` returns the live session as `POST /api/sessions` does.
- [x] Tests:
  - end then continue, over `qm run` and over `qm serve`;
  - every request on both sides of the break rebuilds and verifies;
  - Handoff-ended refusal;
  - the double-continue race.

## Comments

**Built (2026-12-09).**

- **The core operation** is `continueSession(session, { onEvent, readAnswer?, isRunning? })` in `src/continue.ts`. It finds the record (an id or a prefix that fits one), reads it strictly, checks it may be continued, connects afresh to the recorded provider and model, then, under the continue claim, reads the record again, checks again and builds the runner `Session` with `continuing: events`. That constructor (`src/runner.ts`) reopens the record (`new SessionRecord(id, nextSeq)`), rebuilds the conversation from the record's `user_message`, `assistant_message` and `tool_result` events, carries the earlier turns into the usage meter (`UsageMeter.carryOn`) and the earlier blocks and request count into the `RequestLog`, and appends `session_resumed`. Refusals are `CannotContinue` with a `reason`: `unknown`, `running`, `handoff` (with `handoff: { sessionId, startedSessionId }`) or `damaged`; a provider that cannot be reached is the usual `GatewayError`. Nothing is written when it refuses.
- **The event:** `session_resumed` carries only `seq`, `time` and `type`. `lastEnd(events)` in `src/record.ts` is the one reader rule: a session has ended when its last `session_end`/`session_resumed` is a `session_end`. `summarise` (and so `qm sessions`, `qm cost`, `GET /api/sessions…`) uses it; summaries and list entries carry `continued: n` when the record has any `session_resumed`.
- **The Exchange** gets `{ kind: "continued", label: "continued" }` at each `session_resumed`, after the `session_end` item. Turns are numbered on across the break (the next `turn_usage` is `turn` n+1) and the session total sums both sides, so `qm cost` and `/cost` need no change.
- **`qm run --continue <session>`** runs the usual loop on the continued session. It must be given alone: `--provider`, `--model`, `--permissions`, `--tool-output-cap` or `--from` with it is refused.
- **`POST /api/sessions/:id/continue`** (`src/serve/live-api.ts`, through `LiveSessions.continueSession`) answers 201 `{ id, record, session }` as `POST /api/sessions` does; the session then waits for a message on the usual routes. Refusals carry `reason`: 404 `unknown`, 409 `running`, 409 `handoff` with `handoff: { sessionId, startedSessionId }` (the app offers `POST /api/sessions/:id/handoff/start` instead), 422 `damaged`, and 409 with `login` when the provider is not logged in. **Ticket 08 calls this route** for the app's Continue button; the stream it then opens starts with the exchange, ending `session_end`, `continued`.
- **Tests:** `test/continue.test.ts` (`qm run` over pipes, on the Anthropic messages, Copilot chat completions and Codex responses wires) and `test/serve-continue.test.ts` (`qm serve` over HTTP, Anthropic messages and Copilot chat completions), plus a claim test in `test/handoff-claim.test.ts`. The byte check: every request the provider received equals the bytes rebuilt from the record; the continued request repeats all of the last request before the end (`prefixChange` is null); and the same conversation run without a break sends the very same bytes (with the session id, which Codex sends as `prompt_cache_key`, and the fake's own reply ids taken out).

**Decisions.**

1. **What "recorded" covers.** The continued session sends the system prompt and tool definitions from its `session_start`, not this version's, and keeps the recorded folder, permission level and tool output cap; the tools are this version's implementations found by name (refused as `damaged` if one is missing). So tickets 02 and 03, which change the prompt and the tool set, cannot break an old session's cached prefix. Pi validates tool arguments against plain JSON schemas, so recorded definitions work as they are.
2. **The claim.** `src/handoff-claim.ts` now has one `withClaim` underneath `withHandoffClaim` and a new `withContinueClaim`, whose file is `<id>.continue-claim` (separate from a Handoff start's `<id>.start-claim`; the two never meet, since a Handoff-ended session cannot be continued). Of two continues at once, the loser finds `session_resumed` under the claim and is refused as `running`.
3. **"Running" includes "never ended".** A record with no `session_end` after its last start or `session_resumed` cannot be told apart from one killed mid-session, so both are refused as `running` with a message naming both. The spec says only a record ending in `session_end` is reopened; a killed session stays as it is. In `qm serve`, a session the core runs is refused as running by name.
4. **A torn last line** (qm died mid-append) is refused as `damaged`: appending after it would leave an unreadable line inside the record.
5. **The cache warning** is seeded with the last request before the break, rebuilt from the record, so a "no cache benefit" notice on the first turn after the break says whether the prefix changed or the cache simply expired.
6. **The automatic Handoff trigger** is not re-judged on continuing; the next turn's end judges it as usual. Auto-continue's count carries on from `started_from` until the developer types, as in a session that never broke.
7. **The context limit** comes from the fresh connection (Copilot's listing may have changed); `session_resumed` records nothing else.
8. **The page.** `ui/` is left to tickets 07 and 08 (07 is rewriting it in parallel); until then the old page shows the `continued` item through its default line. `qm sessions` shows a continued session as one row with all its turns.
