# 11: List past sessions; per-turn cost table

**What to build:** A developer can list past sessions to find one again, and print a per-turn cost and token table for any of them to study where the tokens went. Both read the session record files directly; there is no SQLite index in this milestone.

**Blocked by:** 07

**Status:** ready-for-agent

**Covers stories:** 30, 31, 45

- [ ] `qm sessions` lists past sessions, newest first, with date, folder, provider, model, turn count and cost.
- [ ] Costs in the list keep their provider and unit; sessions on different providers are never summed together.
- [ ] A command prints, for a chosen session, one row per turn with input, output, cached-read and cache-write tokens and the turn's cost, and a total row.
- [ ] Figures marked as counted locally stay marked in both views.
- [ ] A session record with a torn last line, or one from an interrupted session, still lists and prints.
- [ ] Tests build several sessions through the fake provider and assert on both outputs.
