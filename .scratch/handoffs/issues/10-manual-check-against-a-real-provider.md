# 10: Manual check against a real provider

**What to build:** A person runs Handoffs against a real provider, with the compiled `qm.exe` and the installed app, to close the milestone. It is not automated, since it spends real credits and needs a real context limit. Use Copilot `gpt-4.1`, which costs nothing on the test account, and Codex if it is available.

**Blocked by:** 01, 02, 03, 04, 05, 06, 07, 08, 09

**Status:** not started

**Covers stories:** none directly; it confirms the milestone as a whole

- [ ] A written checklist, added to this ticket: `/handoff` in `qm run`; edit and start on another model; `qm run --from`; a second start refused; the automatic trigger with `handoff.contextShare` set low; auto-continue up to its limit; the same flow in the app; `qm cost --chain`.
- [ ] Every request of every session in the run rebuilds and verifies.
- [ ] The drafting turn read the old session's prefix from cache (cached-read tokens above zero), as the amended ADR-0002 expects. If it did not, find out why and write it down.
- [ ] Each real provider's context-overflow error is recorded, so the fallback in ticket 05 matches the real shape and not only the fakes'.
- [ ] Findings are written under a `## Comments` heading in this file, and the spec's Further Notes is updated.
