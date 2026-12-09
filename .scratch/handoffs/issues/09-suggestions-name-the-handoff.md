# 09: Suggestions name the Handoff

**What to build:** Two Suggestions rules are reworded so their advice points to the Handoff. `context_near_limit` advises lowering `handoff.contextShare`, not "start a new session sooner". `cheaper_model` says "hand off to <model>". There are no new rules, and the figures and thresholds stay the same.

**Blocked by:** 03

**Status:** done

**Covers stories:** 34, 35

- [x] `context_near_limit` names `handoff.contextShare` and its current value.
- [x] `cheaper_model` says "hand off to <model>" and still says a new session, never a switch (ADR-0008).
- [x] The existing suggestions tests are updated for the new wording only; no figures change.

## Comments

**2026-12-08, done.** `RuleSettings` gains `handoffShare`, read with `loadHandoffSettings()` in `src/serve/suggestions-api.ts`, the only caller of `suggest`. `context_near_limit` now advises `lower handoff.contextShare (now 80%)`, or `set handoff.contextShare (now off)` when the setting is null. `cheaper_model` says `hand off to <model>: a new session on it, not a switch of the running session`. No figures or thresholds changed. The tests in `test/serve-suggestions.test.ts` cover the default, a configured 75%, and null. `test/ui.test.ts` changed for the wording only.

Left as found (review judgement calls): `RuleSettings.contextShare` still means `warnings.contextShare` (renaming it `warningShare` would be clearer). The value named is the setting when suggestions are read, not when the session ran, so "lower" can read oddly for a session that was recorded before the trigger existed.
