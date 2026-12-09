# 08: Session Chains in listings, views and `qm cost --chain`

**What to build:** Sessions linked by Handoffs can be followed and costed as a Session Chain. A session's chain is followed backwards through `started_from` and forwards by scanning records for a `started_from` naming it. The session lists show where each session came from and mark an unstarted Handoff. A past session links to the sessions before and after it and shows the chain's total cost. `qm cost <id> --chain` prints the whole chain.

**Blocked by:** 02

**Status:** not started

**Covers stories:** 30, 31, 32, 33

- [ ] A pure function from session records to a session's chain, in order. A record whose `started_from` names a missing session ends the chain there, with a notice.
- [ ] `qm sessions` and the app's session list gain a "from" column and a "Handoff not started" marker.
- [ ] The past-session view links to the sessions before and after it and shows chain totals.
- [ ] `qm cost <id> --chain` prints every session's turns in chain order, with per-session subtotals and per-unit chain totals.
- [ ] Chain totals are given per unit: credits, dollars and notional dollars are never added together, and notional cost stays apart.
- [ ] A serve API resource for a session's chain, so the app and the command line show the same figures.
- [ ] Tests through `qm run`, `qm cost` and the serve API on a chain that crosses providers: order, links, subtotals, per-unit totals; a broken link.
