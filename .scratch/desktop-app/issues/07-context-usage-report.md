# 07: The Context Usage Report

**What to build:** For any session, the page shows its **Context Usage Report**: for the last successful request of each turn, how its context was filled by category (system prompt, tool definitions, user messages, model replies, tool results), against the model's context limit; how each category grew across the session; and the largest parts of the session's last request, by size, with their turn and category. Figures are an **Estimated Split** and say so.

**Blocked by:** 06

**Status:** done

**Covers stories:** 43, 44, 45, 46, 47, 48

- [x] API: a session's context usage report, built from the record alone with the inspector's parts and estimated split.
- [x] Per turn: tokens per category, the total, the context limit (from the record's session start, or the price table) and the share used; a turn with no successful request is shown as such.
- [x] Largest parts: the ten largest parts of the last request, with turn, category, estimated tokens and a short excerpt.
- [x] Every token figure is labelled estimated; a turn counted locally is marked.
- [x] The page shows the per-turn table, a simple stacked bar per turn by category, and the largest parts.
- [x] Tests through the serve API on records from real sessions against the fakes: categories add up to the turn's reported total; growth across a multi-turn session with tool results; the largest part is the big tool result; a session with no limit known.

## Comments

**Layout.** `src/context-report.ts` (the pure module), `src/serve/context-api.ts` (`addContextRoutes`, one line in `apiRouter()`), `ui/context.ts` (the view; `ui/main.ts` only gained a "Context usage" link on the past-session view, under the cost table), a few lines of `ui/style.css` (bar and category colours, classes named after the categories). Tests: `test/serve-context.test.ts` (Anthropic API, plus one Copilot session for the limit stated at session start) and one test in `test/ui.test.ts`.

**API.** `GET /api/sessions/:id/context` → `{ session: SessionListEntry, notice?, ...ContextReport }` (`notice`: a torn last line). Same 404/422 rules as the other session endpoints (`openRecord`).

**For ticket 09 (suggestions): the module's interface.**

```ts
contextReport(events: SessionEvent[], table?: PriceTable): ContextReport
```
- Pure apart from the default `table` (the session's provider's, via `loadPriceTable`), used only for the context limit when `session_start` has no `contextLimit`. Pass it yourself when running over many sessions of one provider.
- `ContextReport` = `{ estimated: true, label, limit: { tokens: number|null, source: "session_start"|"price_table"|null }, turns: TurnContext[], lastRequest: number|null, largestParts: LargestPart[] }`.
- `TurnContext` = `{ turn, request, categories: Record<PartCategory, number>, total, share: number|null, basis: "reported"|"counted_locally", countedLocally }` or `{ turn, request: null, reason }` (no successful request, or the request could not be verified). Every category key is present (0 when none); they add up to `total` exactly. `total` is the last successful request's reported input + cached-read + cache-write (or its local count). `share` = total / limit.
- `LargestPart` = `{ position, turn, category, estimatedTokens, characters, excerpt }`, at most `LARGEST_PARTS` (10), largest first. `turn` is the first turn whose last successful request carried the same content (hash) at that position.
- Also exported: `CATEGORIES` (in request order), `LARGEST_PARTS`.
- "Tool results over half of a session's last-turn context": take the last turn with `request !== null` and compare `categories.tool_result` with `total / 2`. Skip a session where no turn has a request. Context-share warnings can use `share` the same way (null when no limit is known).
- Cost: one `inspectRequest` per turn (each rebuilds the request and the one before it). Over 20 sessions that is fine for now; cache if it shows.
