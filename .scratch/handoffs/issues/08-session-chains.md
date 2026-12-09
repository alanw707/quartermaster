# 08: Session Chains in listings, views and `qm cost --chain`

**What to build:** Sessions linked by Handoffs can be followed and costed as a Session Chain. A session's chain is followed backwards through `started_from` and forwards by scanning records for a `started_from` naming it. The session lists show where each session came from and mark an unstarted Handoff. A past session links to the sessions before and after it and shows the chain's total cost. `qm cost <id> --chain` prints the whole chain.

**Blocked by:** 02

**Status:** done

**Covers stories:** 30, 31, 32, 33

- [x] A pure function from session records to a session's chain, in order. A record whose `started_from` names a missing session ends the chain there, with a notice.
- [x] `qm sessions` and the app's session list gain a "from" column and a "Handoff not started" marker.
- [x] The past-session view links to the sessions before and after it and shows chain totals.
- [x] `qm cost <id> --chain` prints every session's turns in chain order, with per-session subtotals and per-unit chain totals.
- [x] Chain totals are given per unit: credits, dollars and notional dollars are never added together, and notional cost stays apart.
- [x] A serve API resource for a session's chain, so the app and the command line show the same figures.
- [x] Tests through `qm run`, `qm cost` and the serve API on a chain that crosses providers: order, links, subtotals, per-unit totals; a broken link.

## Comments

**2026-12-08, done.** Tests: `test/chains.test.ts` (command line and serve API) and one Playwright test in `test/ui.test.ts`. The chain crosses three providers and units: A and B on Anthropic (dollars), C on Copilot (credits, also in dollars), D on Codex (notional dollars). A hands off to B through `qm run`. C and D are real `qm run` sessions joined on by writing `started_from` into their records, because starting on another provider from `qm run` is ticket 04's. Once 04 lands, those joins could become real starts.

### Where things live (for 07 and 10)

- **`src/chain.ts`**
  - `chainOf(summaries, id): { sessions, notices }` is the pure walk. Summaries come from `summarise` / `summariseFile` in `src/sessions.ts`, a pure read of a record's events. The walk goes backwards through `from` and forwards by scanning for a `from` naming the session. Each of these ends the chain with a notice: a `from` naming a session with no record, a loop, or more than one successor. The last two can only come from a damaged or hand-edited record, since ADR-0002 allows one start per Handoff. On a fork the walk follows the oldest successor.
  - `chainReport(idOrPrefix)` returns `{ id, position, previous, next, sessions: CostReport[], totals, unpriced, notices }`.
  - `chainCostTable` is the text form, for `qm cost <id> --chain`. Notices and per-session notes go to stderr as `qm: note:`.
- **`src/sessions.ts`**
  - `SessionSummary` gains `from?` (from `started_from`) and `handoff` (the record has a `handoff`).
  - `SessionListEntry` gains `from?` and `statusText`.
  - In `sessionList` only, `SessionListEntry` also gains `handoffNotStarted`: the session has a `handoff` and no record's `started_from` names it. `statusText` then reads "ended, Handoff not started". Single-session views leave it out, because only the list scans every record.
  - `costTotals(summaries)` is the shared per-provider/unit/notional grouping that `sessionList` and the chain both use.
- **Serve:** `GET /api/sessions/:id/chain` returns `chainReport`, with `status: "running"` on any session this core is running. The record is opened like the other per-session routes, so the route answers 404, 422 and 401 the same way.
- **Page:** the session list has a "from" column (a link when the record exists) and shows `statusText`. The past-session view has a "Session Chain" section (`#chain-links`, `#chain-totals`) when the chain has more than one session or a notice. Ticket 07's "start from the past session" belongs beside it.
