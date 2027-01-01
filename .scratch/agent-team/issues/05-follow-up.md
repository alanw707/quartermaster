# 05: Send a finished worker back

GitHub: #271

**Release:** 0.7.0

**What to build:** the chief gives a finished worker more to do, such as fixing what a review found, instead of starting a new one.

**Blocked by:** 01

**Covers stories:** 12

**Status:** ready-for-agent

- [ ] A job can name a finished worker of the same chief, including one from before a Handoff. It carries on in the same session, with what it knows, and in the same worktree if it has one.
- [ ] It keeps its recorded profile, tools and model. The job can't change them.
- [ ] Its report has the whole change against where the worker started, not only the latest part, and its checks are run again.
- [ ] The Workers view shows one entry for the worker, with its latest state. Accepting from an older report shows the current changes first.
- [ ] Time and token limits are for this job. Cost adds up on the one record and is counted once.
- [ ] Refused with the reason: unknown, still running, being reviewed, in Trash, worktree gone, changes already accepted or discarded, or more than half its context used.
- [ ] Works after the app was closed and opened again.
- [ ] The full round works in one conversation: write, review, fix, review again with a fresh reviewer, accept.

**Notes:** the chief decides, prompted by `delegate.md`. Choosing a worker to reuse automatically comes with the lead in 0.7.0.
