# 09: Suggestions name the Handoff

**What to build:** Two Suggestions rules are reworded so their advice points to the Handoff. `context_near_limit` advises lowering `handoff.contextShare`, not "start a new session sooner". `cheaper_model` says "hand off to <model>". There are no new rules, and the figures and thresholds stay the same.

**Blocked by:** 03

**Status:** not started

**Covers stories:** 34, 35

- [ ] `context_near_limit` names `handoff.contextShare` and its current value.
- [ ] `cheaper_model` says "hand off to <model>" and still says a new session, never a switch (ADR-0008).
- [ ] The existing suggestions tests are updated for the new wording only; no figures change.
