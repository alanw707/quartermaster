# 11: List past sessions; per-turn cost table

**What to build:** A developer can list past sessions to find one again, and print a per-turn cost and token table for any of them to study where the tokens went. Both read the session record files directly; there is no SQLite index in this milestone.

**Blocked by:** 07

**Status:** done

**Covers stories:** 30, 31, 45

- [x] `qm sessions` lists past sessions, newest first, with date, folder, provider, model, turn count and cost.
- [x] Costs in the list keep their provider and unit; sessions on different providers are never summed together.
- [x] A command prints, for a chosen session, one row per turn with input, output, cached-read and cache-write tokens and the turn's cost, and a total row.
- [x] Figures marked as counted locally stay marked in both views.
- [x] A session record with a torn last line, or one from an interrupted session, still lists and prints.
- [x] Tests build several sessions through the fake provider and assert on both outputs.

## Comments

**2026-12-08, done.** Two new commands, both in `src/sessions.ts`, tests in `test/sessions.test.ts`.

- **`qm sessions`** prints a table to stdout, newest first (file names sorted descending), columns `started (UTC)`, `session`, `provider`, `model`, `turns`, `cost`, `status`, `folder`. The start time is the `session_start` event's `time`, shown as `YYYY-MM-DD HH:MM`. `status` is `ended` when the record has a `session_end`, otherwise `interrupted` (which also covers a session still running). Below the table, one `total: <cost> over N sessions` line per provider and unit, and one `price unknown (<provider>) for N sessions, not in any total` line for sessions with no price. With no records it prints `No sessions yet in <dir>.`
- **`qm cost <session>`** takes an id or unique prefix (it reuses `findRecord`, now exported from `src/reprint.ts`, and its `ReprintError` messages). Stdout: a heading line `Session <id> (<provider>, <model>) started <time> UTC in <cwd>`, a blank line, then a right-aligned table `turn input output cached-read cache-write cost` with one row per `turn_usage` event and a `total` row. Notes about the record go to stderr as `qm: note: ...`: no `session_end`, and the count of unreadable (torn) lines skipped.
- **Cost cells** are `formatCost(cost, countedLocally)` from `src/cost.ts`, so they read like the turn-end lines: `$0.008655 (anthropic, USD)`, with `, counted locally` inside the parentheses when marked. A missing price is `price unknown (<provider>)`; a session with no turns is `no turns`. Session cost is `sessionTotal(turns)` over the record's `turn_usage` events.
- **Torn records.** Both views read records with their own tolerant reader that skips lines that are not valid JSON; `readEvents` in `src/record.ts` is unchanged and still throws on them.
- **Other providers.** Only Anthropic can run a session at this commit, so the test for "never summed across providers" copies a real record under a new id with `provider` set to `copilot` and `unit` to `credits`. Ticket 10 should replace that with a real Copilot session. Nothing in the views is provider-specific: whatever `cost` object `turn_usage` carries is shown with its own provider and unit, and totals are grouped by both. If ticket 10 widens `cost` to carry credits beside dollars (for example a list of labelled amounts), `costCell` in `src/sessions.ts` and the grouping in `listSessions` must show each amount with its label and group each separately; `sessionTotal` would need the same change. Notional cost (GLOSSARY) should then be shown apart, not summed with real cost.
- The `folder` column is last because paths are long; the table is not truncated to the terminal width.
