# 06: Plans can name an agent for each job

GitHub: #272

**Release:** 0.7.0

**What to build:** a Delegate, Goal or Workflow plan says which agent does each job, and the developer sees it before pressing Start.

**Blocked by:** 01, 03

**Covers stories:** 1, 7

**Status:** ready-for-agent

- [ ] The planning instructions list the agents and the same choosing rules as `delegate.md`.
- [ ] The plan card shows each job's agent, whether it can change files, and the model it would use.
- [ ] A job without `access` gets its agent's. One asking for more is a problem on the card, before Start.
- [ ] A job may have no agent, and then runs as a plain worker. With agents turned off, the planning instructions don't mention them.
- [ ] An unknown agent, or one that is gone when the plan is started, is a problem that names it.
- [ ] A saved workflow keeps its agents. One saved before this release runs as it did.
- [ ] Delegating to another repository uses the agents of that repository's session.

**Notes:** `job()` in `src/plan-draft.ts` drops fields it doesn't know, so an agent would vanish silently today. Also touched: `planRequest`, `draftOf`, `Assignment` and `validate`.
