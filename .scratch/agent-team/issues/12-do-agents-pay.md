# 12: See whether agents pay off

GitHub: #285

**Release:** 0.6.0

**What to build:** `qm agents` shows, for each agent and over all sessions, what it cost, how its work turned out and what it saved, so a developer can keep the ones that help and turn off the rest.

**Blocked by:** 02, 03

**Covers stories:** 16

**Status:** implemented. See test/agent-metrics.test.ts, including the 300-worker fixture, and the 30-day report in Command center.

**Recorded**

- [ ] A worker's `session_start` also records the size of the tool definitions and skills it was sent, and of those a worker without an agent would have been sent in the same place. A chief's records what the agent list adds to its definitions. Sizes only, no text.
- [ ] The rest is read from existing records: usage per turn, `worker_report`, `worker_accepted`, `worker_discarded` and refused calls. A follow-up from ticket 05 counts as sent back.
- [ ] No model request is made for any of it, and nothing leaves the computer.

**Reported**

- [ ] One module works the figures out. `qm agents` prints them, with `--json` for all of it, and ticket 07 puts them on the Agents page in 0.7.0. The command center's Tokens panel links to the command's figures until then.
- [ ] A lead's own requests are counted separately, so the cost of having one is never hidden in the agents' figures (ticket 20).
- [ ] The last 30 days by default, or `--days <n>`, or `--all`.
- [ ] One row per agent and one for workers without an agent: jobs, tokens and cost per job, time, finished or failed. For those that write: accepted, sent back, discarded, and not yet decided.
- [ ] Measured figures and estimates are in separate columns, and a line under the table says how the estimates are made.
- [ ] Two estimates, never added together, since they overlap: tokens not sent, and the same tokens priced on the chief's model (`src/reprice.ts`). Cached tokens count at the cached price.
- [ ] What agents add is subtracted: the list in the chief's requests, counted once per chief and not per job, and loaded skills. A loss is shown as "extra", not hidden.
- [ ] A missing price shows tokens without a cost. Different currencies or units are never summed.
- [ ] With fewer than 10 finished jobs on either side, no comparison is made and it says so.
- [ ] It says once that agents get different work, so the figures show a trend and not proof.
- [ ] A worker from before this ticket counts as one without an agent, and only in the measured figures.
- [ ] Right with 300 workers, across a Handoff, and with a worker whose chief was deleted. Reads each record once and through the session index, so a second run is quick.

**An early look, only after the maintainer's yes: it uses paid model quota**

[Results and follow-up](../astra-early-comparison.md). Keep specialists optional and revisit cache costs before expanding their use.

- [x] As soon as 02 and 03 work, the same 3 small tasks with and without agents, 3 times each. Say the expected cost first. If agents aren't cheaper at the same quality, stop and rethink before building 04 to 07.

**Notes:** tokens come first, since a subscription's cost is only notional. The estimate assumes a worker would have made the same requests either way, which nobody can know. Ticket 11 has the real comparison.
