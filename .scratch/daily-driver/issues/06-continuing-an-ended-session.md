# 06: Continuing an ended session

**What to build:** A session that ended for any reason but `handoff` can be continued.
- The core reopens its record and rebuilds the conversation from it.
- It appends `session_resumed` and runs on with the **recorded** model, prompt texts, tools and permission level. The provider connection is made fresh.
- The record is never rewritten (ADR-0003).
- It is exposed as `qm run --continue <session>` and a `qm serve` route. The app's button comes in ticket 08.

**Blocked by:** None (can start immediately)

**Status:** todo

**Covers stories:** 27–30

- [ ] `session_resumed` `{ time }` follows the last `session_end`. Readers treat a session as running again until its next `session_end`.
- [ ] The continued session's next request has the same prefix as its last request before the end, so the provider's cache still applies. Check the bytes with the fake provider.
- [ ] A session ended by `handoff` refuses, naming its Handoff (`qm run --from` / the start-from-Handoff route). An unknown or running session refuses clearly.
- [ ] Two continues at once: only one wins, using the same claim mechanism as Handoff starts (`src/handoff-claim.ts`).
- [ ] The Exchange shows a "continued" marker at the break. Cost per session sums across the break.
- [ ] `POST /api/sessions/:id/continue` returns the live session as `POST /api/sessions` does.
- [ ] Tests:
  - end then continue, over `qm run` and over `qm serve`;
  - every request on both sides of the break rebuilds and verifies;
  - Handoff-ended refusal;
  - the double-continue race.
