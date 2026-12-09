# 12: Follow-ups from the real run

**What to build:** Fix what ticket 11's real run found. The inspector shows a cache that ends partway through a part, and every per-session view reports a session this core is running as running.

**Blocked by:** 11 (its `## Comments` hold the observed figures)

**Status:** ready-for-agent

**Covers stories:** 36, 37 (cached prefix), 25 (status shown truthfully)

- [ ] When the reported cached-read tokens end inside a part, the inspector marks that part as partly cached, with its estimated cached tokens (for ticket 11's figures: system prompt and tool definitions cached, then the 2,511-token message about 2,435 cached), instead of showing it as not cached. Whole parts before it stay cached; parts after it are not. The page shows it.
- [ ] The context usage report's largest-parts list and any figure that uses the cached flag stay consistent with the change.
- [ ] Every per-session API response that carries a session summary (context report, repricing, inspector, cost table, suggestions where it lists sessions) says `running` for a session this core is running, as the session list does.
- [ ] Tests through the serve API: a scripted cached-read count that ends inside a part; a running session's context and repricing summaries say `running`.
