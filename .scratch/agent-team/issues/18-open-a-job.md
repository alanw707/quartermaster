# 18: Open a job, then every step

GitHub: #293

**Release:** 0.6.0, [the command center](../command-center.md)

**What to build:** two clicks from a job's name to every command it ran.

**Blocked by:** 13

**Covers stories:** 6, 7

**Status:** Active jobs load their current worktree counts and checks on demand. All work retains its filter, focused row and scroll position when returning from a job. Open a worker in place or search All work. The Back to job path restores the conversation and the job, covered by test/ui-combined.test.ts. See test/center-report.test.ts.

- [x] Level 2 shows, in this order: what it is about, progress, what changed with files and line counts, what was checked, what was not, then agent, model, time and tokens.
- [x] **Not checked** lists the agent's own words, and checks that failed or didn't run. With nothing to list it says all checks passed, and only if they did.
- [x] **See every step** opens the worker's session as it is today, with its Inspector. Nothing is rebuilt.
- [x] Escape, Back and the path at the top return you one level, to the same place in the conversation.
- [ ] It updates while open, without moving what you are reading.
- [ ] Works for a job in progress, done, stuck, stopped, accepted or discarded, and for workers from before this release.
- [x] **All work** lists every job and conversation, with search.

**Notes:** Diffs use the existing view.
