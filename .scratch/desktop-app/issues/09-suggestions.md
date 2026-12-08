# 09: Suggestions

**What to build:** The page shows **Suggestions** drawn from the most recent session records by fixed rules, each with the figures that support it and the sessions it came from. They change nothing by themselves. With nothing to suggest, the view says so.

**Blocked by:** 07, 08

**Status:** ready-for-agent

**Covers stories:** 55, 56, 57, 58, 59, 60, 61, 62

- [ ] API: suggestions over the most recent sessions (default 20, settable per request), each with a rule id, a sentence of advice, the figures behind it and the session ids.
- [ ] Rule: repeated cache misses, when a session has two or more turns after its first whose requests read nothing from cache where the provider reports cached tokens.
- [ ] Rule: tool results over half of a session's last-turn context, by the context usage report.
- [ ] Rule: context above the warning share (the configured context warning) in a session.
- [ ] Rule: a priced model of the same provider would have cost under half for the session's tokens, by repricing, with advice that points to a new session on that model, never a switch mid-session (ADR-0008), and the repricing notice.
- [ ] Thresholds are constants in one place.
- [ ] The page shows the suggestions with their figures and links to the sessions.
- [ ] Tests through the serve API on records from real sessions against the fakes: each rule fires on a session built to trip it and stays silent on a session that does not; no suggestions at all on a clean session set.
