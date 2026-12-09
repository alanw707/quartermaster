# 05: When drafting fails: interrupts and the rule-built fallback

**What to build:** A drafting turn that fails no longer leaves the developer stuck. When the drafting request fails at the provider's context limit, the core builds the Handoff from the record by fixed rules, in the same sections and marked rule-built. For any other failure, after the usual retries, the client offers "retry drafting" or "build by fixed rules". An interrupt during drafting cancels the Handoff and leaves the session open.

**Blocked by:** 02

**Status:** not started

**Covers stories:** 13, 14, 15

- [ ] The rule-built Handoff is a pure function of the session's events. It fills Goal with the first user message, Files involved with the files written or edited, and Done so far with the last model reply, and leaves Decisions made, Next steps and Open questions empty for the developer to fill.
- [ ] Context-limit failures are recognised for each provider's wire (the fakes' overflow error shapes, matched to what the real services send where known), and lead straight to the fallback.
- [ ] The `handoff` event records `drafted: "rules"`. The CLI, and later the app, label it rule-built wherever it is shown.
- [ ] Any other failure, after the existing retries, asks the client: `[r]etry drafting · [b]uild by fixed rules` in `qm run`.
- [ ] Ctrl+C during drafting ends the drafting turn as interrupted, records no `handoff`, and leaves the session open for the next message.
- [ ] Tests through `qm run`: the fake returns a context-overflow error and the fallback's text and record follow; another error and both choices; an interrupt during drafting.
