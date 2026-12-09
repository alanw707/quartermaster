# 12: Follow-ups from the real run

**What to build:** Fix what ticket 11's real run found. The inspector shows a cache that ends partway through a part, and every per-session view reports a session this core is running as running.

**Blocked by:** 11 (its `## Comments` hold the observed figures)

**Status:** done

**Covers stories:** 36, 37 (cached prefix), 25 (status shown truthfully)

- [x] When the reported cached-read tokens end inside a part, the inspector marks that part as partly cached, with its estimated cached tokens (for ticket 11's figures: system prompt and tool definitions cached, then the 2,511-token message about 2,435 cached), instead of showing it as not cached. Whole parts before it stay cached; parts after it are not. The page shows it.
- [x] The context usage report's largest-parts list and any figure that uses the cached flag stay consistent with the change.
- [x] Every per-session API response that carries a session summary (context report, repricing, inspector, cost table, suggestions where it lists sessions) says `running` for a session this core is running, as the session list does.
- [x] Tests through the serve API: a scripted cached-read count that ends inside a part; a running session's context and repricing summaries say `running`.

## Comments

**2026-12-09.** Each inspected part now carries `partlyCached` and `cachedTokens` (its estimated tokens read from cache) beside `cached` (wholly cached): the reported cached-read tokens are laid over the parts' estimated tokens from the start, so leading parts that fit are cached, the part where the count runs out is partly cached, later parts are not. `cache` gains `endsInside: { position, cachedTokens } | null`; `parts`/`endsAfter` still count whole parts. The page shows `partly cached (about N)` in the parts table and "ends inside part P (category), about N of its M estimated tokens cached" in the cache line. The context report's largest parts carry the same three fields (and a cache column on the page); no other report figure used the flag.

Running status: `openRecord(id, live)` in `src/serve/sessions-api.ts` now returns the record with `session`, the one summary with the live overlay, used by the session, cost, context and repricing routes. The inspector and suggestions responses carry no session summary, so nothing changed there.

Tests: `serve-inspector` (cache ending inside a long user message), `serve-context` (largest parts match the inspector's cache figures), `serve-live` (context, repricing and cost say `running`), `ui` (the page shows the partly cached part).
