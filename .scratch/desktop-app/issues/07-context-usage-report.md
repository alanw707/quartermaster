# 07: The Context Usage Report

**What to build:** For any session, the page shows its **Context Usage Report**: for the last successful request of each turn, how its context was filled by category (system prompt, tool definitions, user messages, model replies, tool results), against the model's context limit; how each category grew across the session; and the largest parts of the session's last request, by size, with their turn and category. Figures are an **Estimated Split** and say so.

**Blocked by:** 06

**Status:** ready-for-agent

**Covers stories:** 43, 44, 45, 46, 47, 48

- [ ] API: a session's context usage report, built from the record alone with the inspector's parts and estimated split.
- [ ] Per turn: tokens per category, the total, the context limit (from the record's session start, or the price table) and the share used; a turn with no successful request is shown as such.
- [ ] Largest parts: the ten largest parts of the last request, with turn, category, estimated tokens and a short excerpt.
- [ ] Every token figure is labelled estimated; a turn counted locally is marked.
- [ ] The page shows the per-turn table, a simple stacked bar per turn by category, and the largest parts.
- [ ] Tests through the serve API on records from real sessions against the fakes: categories add up to the turn's reported total; growth across a multi-turn session with tool results; the largest part is the big tool result; a session with no limit known.
