# 06: Auto-continue

**What to build:** With `handoff.autoContinue` on, an automatic Handoff starts its new session at once, on the same provider, model, folder and permission level, and sends the Handoff as its first message. After `handoff.autoContinueLimit` automatic Handoffs in a row (default 3) it waits for the developer instead. Any message the developer types resets the count.

**Blocked by:** 03, 04

**Status:** not started

**Covers stories:** 27, 28, 29

- [ ] `handoff.autoContinue` (default `false`) and `handoff.autoContinueLimit` (default 3, a whole number above zero) are read and checked with the other `handoff` settings.
- [ ] Only the automatic trigger auto-continues. `/handoff` always waits for the developer.
- [ ] The count travels in `started_from` (`autoContinueCount`). A message the developer types resets it to zero, and at the limit the runner waits as if auto-continue were off, saying why.
- [ ] Permission prompts are still asked in an auto-continued session.
- [ ] The rule that one Handoff starts one session holds for auto-continue too.
- [ ] Tests through `qm run`: a chain of automatic Handoffs that stops at the limit; a typed message resets the count; `/handoff` does not auto-continue; a permission prompt in an auto-continued session.
