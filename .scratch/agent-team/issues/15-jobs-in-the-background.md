# 15: A lead whose jobs run in the background

GitHub: #290

**Release:** 0.6.0, [the command center](../command-center.md)

**What to build:** you can keep talking while jobs run, and hear about each one as it ends.

**Blocked by:** none

**Covers stories:** 3, 11

**Status:** in progress. See ADR-0040 and `test/lead.test.ts`. The bot name records the mode. A manual Handoff reserves results for the new session. The original process retains ownership until writes settle. The deferred option sends one summary. Hand off now starts the successor immediately. The live and restart tests cover steering, permission routing and report delivery in test/lead.test.ts and test/ui-command-center.test.ts.

- [x] A session can start in `lead` mode. It gets read and search tools, `delegate`, and a way to ask you. It gets no edit, write or shell, and can't reach them through `tool_search`. The mode is recorded and kept when the session continues.
- [x] In this mode `delegate` returns at once, and its jobs run on. An ordinary session behaves as today.
- [x] Each job reports as it ends, not when its whole call has ended.
- [x] No model request is made while jobs run and nothing needs the lead. Tested with a fake provider that counts.
- [ ] Reports that arrive close together, or while the lead is answering, are read in one request.
- [x] Reports stay labelled as untrusted data.
- [ ] More calls can start while jobs run. `workers` limits and every budget hold across all of them, and a job that must wait says so.
- [x] A message from you is answered first. Jobs carry on.
- [ ] Cancelling one job leaves the others.
- [ ] After a restart or crash, a job that was running is shown as stopped, keeps its worktree, and can be carried on. Its report is never lost or given twice.
- [x] A Handoff while jobs run passes them to the next session, which gets their reports.
- [x] An ADR records the mode and what it changes in ADR-0023.

**Notes:** Start from `steerableDelegate`, `trackGroup` and `nextMessages` in `src/runner.ts`. Most of it exists for steering; what is new is starting this way, one report per job, and surviving a restart.
