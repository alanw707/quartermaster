# 07: Per-turn usage and cost readout

**What to build:** After every turn the developer sees the tokens the turn consumed, what it cost, the running session total, and how full the context window is. Prices come from a table a teammate can read and update. Every cost figure is labelled with its provider and unit. This ticket delivers it for the Anthropic API; Copilot credits arrive in ticket 10.

**Blocked by:** 01

**Status:** done

**Covers stories:** 16, 17, 18, 19, 22, 39, 43, 44

- [x] After each turn the input, output, cached-read and cache-write token counts are printed, summed over all requests in the turn.
- [x] After each turn its cost is printed in dollars from the Anthropic price table, labelled with provider and unit.
- [x] A running session total is printed after each turn.
- [x] The context in use is printed as a share of the model's context limit.
- [x] Prices live in a readable data file, one table per provider; changing a price changes the printed cost without a code change. A model missing from the table prints tokens and says its price is unknown.
- [x] When a response carries no usage, tokens are counted locally and the figures are marked as counted locally.
- [x] Usage is written to the session record, so the same figures can be recomputed later from the record alone.
- [x] Tests assert the printed figures against scripted usage from the fake provider, including a response with no usage.

## Comments

**2026-12-08, done.** All criteria are met through the fake provider, with one gap in proof. "Summed over all requests in the turn" is implemented (the meter adds every response of a turn), but no test drives a turn of more than one request, because there are no tools at this commit. Ticket 03 should add a tool-loop turn with scripted usage on both requests and assert the summed line.

Notes for later tickets:

- **Where it prints.** Four lines on stderr after each turn, so stdout still carries only replies: `turn N tokens: 1,000 input, 200 output, 5,100 cached-read, 300 cache-write`, `turn N cost: $0.008655 (anthropic, USD)`, `session cost: $0.016455 (anthropic, USD) over 2 turns`, `context: 6,600 of 200,000 tokens (3.3%)`. Figures counted locally carry the words `counted locally`. A model with no price prints `price unknown`, never `$0`.
- **Price tables.** `prices/<provider>.json` in the repo, one file per provider, imported by `src/cost.ts` so a compiled executable carries it. Shape: `{ provider, unit, perTokens, notes, models: { "<model id>": { input, output, cacheRead, cacheWrite, contextLimit } } }`. A user file at `<QM_HOME>/prices/<provider>.json` with the same shape replaces built-in rows model by model. Ticket 10 adds `prices/copilot.json` and registers it in `BUILT_IN` in `src/cost.ts`.
- **Anthropic figures** are copied from Pi 0.73.1's model table (23 models, up to `claude-opus-4-7`) and have not been checked against Anthropic's price page; ticket 13 should do that. Newer models are not listed, so they print `price unknown` and `limit unknown` until someone adds a row. Long-context surcharges and 1-hour cache writes are not modelled.
- **Record.** One `turn_usage` event is appended after each turn's messages: `{ turn, provider, model, requests, countedLocally, tokens: { input, output, cacheRead, cacheWrite }, price: { unit, perTokens, input, output, cacheRead, cacheWrite } | null, cost: { provider, unit, amount } | null, context: { tokens, limit | null, countedLocally? } }`. The price applied is stored with the turn, so a later price change does not alter what an old session reports. `sessionTotal(turns)` and `formatTurnUsage(turn, total)` in `src/cost.ts` work from these events alone; ticket 11 can build both of its views on them. The record-order test in `test/session.test.ts` now expects `turn_usage` after each turn.
- **Cost module interface.** `new UsageMeter({ provider, model, systemPrompt, tools, contextLimit? })`, then `startTurn(history)`, `observe(message)` for every completed message of the turn (any role, in order), `endTurn()` returning the `turn_usage` fields, and `total()`. The runner must pass the real tool definitions once tools exist (it passes `[]` today); that matters only for local counting. The runner already calls `observe` for every `message_end`, whatever the role. `contextLimit`, when given, wins over the table: that is the hook for Copilot's model listing (ticket 10). `cost` is one labelled amount; ticket 10 will need to widen it to carry credits beside dollars.
- **Context in use** is the last request's input + cached-read + cache-write + output tokens, that is, what the next request will carry. Ticket 08's context warning can read `context` from the `turn_usage` fields, and its no-cache notice can read `tokens.cacheRead`.
- **Counting locally** is one token per four characters of the system prompt, tool definitions and message text, rounded up. It is rough. A response is treated as carrying no usage when all four counts are zero and it did not fail; a failed request with no usage adds nothing.
- **The fake provider** script takes `usage: { input, output, cacheRead?, cacheWrite? }`, or `usage: null` for a response with no usage figures.
- A user price file that is not valid JSON stops `qm run` at start with an uncaught error naming the file; it is not yet a tidy `qm:` message.
