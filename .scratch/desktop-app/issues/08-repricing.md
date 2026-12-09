# 08: Repricing

**What to build:** For any session, the developer picks another model from any provider's price table, and the page shows what the session's recorded tokens would have cost there, per turn and in total, beside the session's own cost, with a notice that it cannot say whether that model would have done the work as well or in the same tokens.

**Blocked by:** 03

**Status:** done

**Covers stories:** 49, 50, 51, 52, 53, 54

- [x] API: the priced models of every provider's table (the built-in tables with user overrides applied, as the meter loads them).
- [x] API: a session repriced against a named provider and model: per-turn and total cost in the target table's provider and unit (with credits and dollars both when the target is Copilot, and notional kept notional), the session's own cost per turn beside it, and the notice.
- [x] A target model with no price returns a clear refusal; a turn whose context exceeds the target's context limit is flagged.
- [x] Turns with no response are not priced, as in `qm cost`.
- [x] Nothing is written to the record.
- [x] The page has a repricing view with a model picker.
- [x] Tests through the serve API: an Anthropic session repriced to another Anthropic model, to Copilot (credits and dollars) and to Codex (notional); an unpriced target; a turn over the target's limit; the record unchanged afterwards.

## Comments

**Layout.** `src/reprice.ts` (the pure module), `src/serve/reprice-api.ts` (`addRepriceRoutes`, one line in `apiRouter()`), `ui/reprice.ts` (the view; `ui/main.ts` only gained a "Reprice" link on the past-session view), tests in `test/serve-reprice.test.ts` and one in `test/ui.test.ts`. `cost.ts` gained `priceTableProviders()` (the providers with a built-in table).

**API.**
- `GET /api/prices` → `{ providers: PricedModels[] }`, `PricedModels` = `{ provider, unit, alsoIn: string[], notional, models: { model, contextLimit|null }[] }`. Only models with all four prices are listed (sorted); user overrides applied via `loadPriceTable`.
- `GET /api/sessions/:id/reprice?provider=..&model=..` → `{ session: SessionListEntry, ...Repricing }` (see below); `notes` also carries a torn-last-line notice. Missing `provider`/`model` → 400; unpriced target (unknown provider, unknown model, or a row without all four prices) → 422 `{ error: "... cannot be repriced against it", target }`.

**For ticket 09 (suggestions): the module's interface.**

```ts
reprice(events: readonly SessionEvent[], target: { provider, model }, table = loadPriceTable(target.provider))
  : Repricing | RepricingRefused
```
- Pure apart from the default `table`; pass the table yourself to try many models of one provider with one load (`Object.keys(table.models)`, or `pricedModels([provider])[0].models`).
- `RepricingRefused` = `{ kind: "unpriced", target, error }`. `Repricing` = `{ kind: "repriced", target: { provider, model, unit, alsoIn, notional, contextLimit|null }, turns: RepricedTurn[], total: { tokens, cost, costText, own: { cost, costText } }, overLimit: number[], notice, notes }`.
- `RepricedTurn` = `{ turn, tokens, responded, cost, costText, own: { cost, costText }, context, overLimit }`.
- For "a priced model in the same provider at under half the cost": compare `total.cost.amount` with `total.own.cost.amount` (both non-null and the same provider/unit when the target is the session's own provider), and skip a candidate whose `overLimit` is non-empty, since it could not have taken those turns. Skip the session's own model.
- Turns with no response (`requests === 0`) are unpriced and never flagged over the limit (their context is the previous turn's). Copilot's table has no context limits, so nothing is flagged against Copilot targets (a note says so).
- Costs carry the target's marks: `countedLocally` and "cached tokens not reported" from the recorded turn.
