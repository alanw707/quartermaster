# 07: Per-turn usage and cost readout

**What to build:** After every turn the developer sees the tokens the turn consumed, what it cost, the running session total, and how full the context window is. Prices come from a table a teammate can read and update. Every cost figure is labelled with its provider and unit. This ticket delivers it for the Anthropic API; Copilot credits arrive in ticket 10.

**Blocked by:** 01

**Status:** ready-for-agent

**Covers stories:** 16, 17, 18, 19, 22, 39, 43, 44

- [ ] After each turn the input, output, cached-read and cache-write token counts are printed, summed over all requests in the turn.
- [ ] After each turn its cost is printed in dollars from the Anthropic price table, labelled with provider and unit.
- [ ] A running session total is printed after each turn.
- [ ] The context in use is printed as a share of the model's context limit.
- [ ] Prices live in a readable data file, one table per provider; changing a price changes the printed cost without a code change. A model missing from the table prints tokens and says its price is unknown.
- [ ] When a response carries no usage, tokens are counted locally and the figures are marked as counted locally.
- [ ] Usage is written to the session record, so the same figures can be recomputed later from the record alone.
- [ ] Tests assert the printed figures against scripted usage from the fake provider, including a response with no usage.
