# 08: Repricing

**What to build:** For any session, the developer picks another model from any provider's price table, and the page shows what the session's recorded tokens would have cost there, per turn and in total, beside the session's own cost, with a notice that it cannot say whether that model would have done the work as well or in the same tokens.

**Blocked by:** 03

**Status:** ready-for-agent

**Covers stories:** 49, 50, 51, 52, 53, 54

- [ ] API: the priced models of every provider's table (the built-in tables with user overrides applied, as the meter loads them).
- [ ] API: a session repriced against a named provider and model: per-turn and total cost in the target table's provider and unit (with credits and dollars both when the target is Copilot, and notional kept notional), the session's own cost per turn beside it, and the notice.
- [ ] A target model with no price returns a clear refusal; a turn whose context exceeds the target's context limit is flagged.
- [ ] Turns with no response are not priced, as in `qm cost`.
- [ ] Nothing is written to the record.
- [ ] The page has a repricing view with a model picker.
- [ ] Tests through the serve API: an Anthropic session repriced to another Anthropic model, to Copilot (credits and dollars) and to Codex (notional); an unpriced target; a turn over the target's limit; the record unchanged afterwards.
