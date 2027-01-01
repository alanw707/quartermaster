# 10: Old workers move to Trash

GitHub: #276

**Release:** 0.7.0

**What to build:** workers that finished 14 days ago move to Trash, and nothing the developer relies on changes.

**Blocked by:** 09

**Covers stories:** 13

**Status:** ready-for-agent. The one to leave for later if 0.7.0 needs to be smaller.

- [ ] A worker moves when more than `workers.trashAfterDays` have passed since it last ended, was opened or was restored, whichever is latest. It isn't open and has no worktree left.
- [ ] This includes workers that stopped without a report, once nothing is running them.
- [ ] Workers of a session with a running or paused goal or workflow stay.
- [ ] One with changes still to accept never moves, however old.
- [ ] First the chief's record gets a new kind of event with the worker's `turn_usage` rows, its link to the chief, its agent and the sizes ticket 12 records, status, report and verdict. One total isn't enough: a worker that changed provider has several costs. If that can't be written, the worker stays.
- [ ] That copy is used only when the worker's own record is not in the list, and is never counted twice.
- [ ] The chief's Workers view, `qm cost --tree`, `qm sessions`, `qm agents` and Usage show the same figures before and after, and after Trash is emptied.
- [ ] A restored worker counts its cost once and is never moved automatically again, nor are others restored with it.
- [ ] Budgets for the day, month and tree are unaffected, soft and hard, before the move, after it, after Trash is emptied and after a restore. Soft budgets don't read Trash today.
- [ ] Runs in the background after the app starts and then once a day. Two running copies don't move the same worker twice.
- [ ] Settings has the number of days, with "Never". A project can't change it.
- [ ] The first time any are moved, the app says so once, with a way to the setting.
- [ ] Trash is never emptied automatically.
