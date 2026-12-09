# 09: Suggestions

**What to build:** The page shows **Suggestions** drawn from the most recent session records by fixed rules, each with the figures that support it and the sessions it came from. They change nothing by themselves. With nothing to suggest, the view says so.

**Blocked by:** 07, 08

**Status:** done

**Covers stories:** 55, 56, 57, 58, 59, 60, 61, 62

- [x] API: suggestions over the most recent sessions (default 20, settable per request), each with a rule id, a sentence of advice, the figures behind it and the session ids.
- [x] Rule: repeated cache misses, when a session has two or more turns after its first whose requests read nothing from cache where the provider reports cached tokens.
- [x] Rule: tool results over half of a session's last-turn context, by the context usage report.
- [x] Rule: context above the warning share (the configured context warning) in a session.
- [x] Rule: a priced model of the same provider would have cost under half for the session's tokens, by repricing, with advice that points to a new session on that model, never a switch mid-session (ADR-0008), and the repricing notice.
- [x] Thresholds are constants in one place.
- [x] The page shows the suggestions with their figures and links to the sessions.
- [x] Tests through the serve API on records from real sessions against the fakes: each rule fires on a session built to trip it and stays silent on a session that does not; no suggestions at all on a clean session set.

## Comments

**Layout.** `src/suggestions.ts` (the pure module: `THRESHOLDS`, the four rules, `suggest`), `src/serve/suggestions-api.ts` (`addSuggestionRoutes`, one line in `apiRouter()`; it reads the records and gathers each session's facts), `ui/suggestions.ts` (the view; `ui/index.html` gained a "Suggestions" link in the header and `ui/main.ts` its click handler), a few lines of `ui/style.css`. Tests: `test/serve-suggestions.test.ts` and one test in `test/ui.test.ts`.

**API.** `GET /api/suggestions?recent=N` (default `THRESHOLDS.recentSessions`, 20; not a whole number of 1 or more → 400) → `{ recent, sessions: string[] (newest first), skipped: {id, reason}[], suggestions: Suggestion[], message? }`. `message` ("Nothing to suggest: ...") is present only when there are no suggestions. A damaged record is skipped and listed in `skipped`; a torn last line is read as elsewhere. Nothing is written.

**Suggestion** = `{ rule, advice, figures: { name, label, value: number|string|null }[], sessionIds: string[], notice? }`. One suggestion per session per rule, in record order then rule order. `name` is stable for code and tests; `label` is for people; shares and ratios are 0..1 numbers (the page shows them as percentages).

**Rules** (each `(facts, settings) => Suggestion[]`, over `SessionFacts` = `{ id, provider, model, turns: TurnUsage[], context: ContextReport, repricings: Repricing[] }`):
- `repeated_cache_misses`: turns after the first that got a response, were not counted locally and had cache figures reported, with `cacheRead === 0`; fires at `THRESHOLDS.cacheMissTurns` (2). Figures: `turns_without_cache_reads` ("2, 4"), `turns_judged`, `input_tokens_uncached`.
- `tool_results_fill_context`: the context report's last turn with a request; `tool_result / total > THRESHOLDS.toolResultShare` (0.5). Figures: `turn`, `context_tokens`, `tool_result_tokens`, `tool_result_share`.
- `context_near_limit`: the fullest turn whose report `share` is above the configured `warnings.contextShare` (`loadWarningSettings()`, a setting rather than a constant; null turns the rule off). Figures: `turn`, `context_tokens`, `context_limit`, `share`, `warning_share`.
- `cheaper_model`: the session repriced against every other priced model of its own provider (one table load per provider); a candidate whose `overLimit` is non-empty, or whose cost is in another unit or notional-ness, is skipped; fires when the cheapest candidate's total is under `THRESHOLDS.cheaperModelRatio` (0.5) of the session's own. Advice points to a new session on that model, "not by switching" (ADR-0008); `notice` is the repricing notice. Figures: `model`, `cost`, `cheaper_model`, `cheaper_cost`, `cost_ratio`.

**Notes.** Test sessions that should trip nothing run on `claude-3-haiku-20240307`, the cheapest priced Anthropic model; any other model trips `cheaper_model`. Cost: per session, one context report (one `inspectRequest` per turn) plus one repricing per priced model of its provider (about 20 for Anthropic, cheap). Fine for 20 sessions; cache if a larger `recent` gets slow.

**Review fixes.** `cheaper_model` is now aggregated (one suggestion per session model → cheaper model, with its sessions and totals) and floored at `THRESHOLDS.cheaperModelMinSaving` ($0.10 per session); `repeated_cache_misses` skips turns under `THRESHOLDS.minCacheableTokens` (1,024 input tokens per request); the facts-gathering moved into `src/suggestions.ts` (`sessionFacts`, `priceTables`). The cheaper-model tests now use $0.33 Sonnet sessions. See the spec's Further Notes, "Review fixes".
