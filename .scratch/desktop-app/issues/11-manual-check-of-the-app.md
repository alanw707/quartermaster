# 11: Manual check of the app against a real provider

**What to build:** A short manual run of the installed app against a real provider, to close the milestone: a session with a tool call and a permission prompt, the inspector on its requests, its context usage report, a repricing, and the suggestions page.

**Blocked by:** 05, 06, 07, 08, 09, 10

**Status:** ready-for-human

**Covers stories:** none directly; it confirms the milestone as a whole

- [ ] A session on Copilot or Codex from the app, with a write allowed and a command denied, and an interrupt.
- [ ] Two sessions at once, both records verifying (`qm request` on each).
- [ ] The inspector on the second turn's request shows a cached prefix where the provider reports cached tokens.
- [ ] The context usage report and a repricing for that session read sensibly.
- [ ] Closing the app ends the sessions as `app_closed` and leaves no `qm` process.
- [ ] Findings written under `## Comments` here.
