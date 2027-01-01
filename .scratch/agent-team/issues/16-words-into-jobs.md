# 16: Your words become jobs

GitHub: #291

**Release:** 0.6.0, [the command center](../command-center.md)

**What to build:** say what you need, and the right number of jobs starts, each with the right agent and a name you understand.

**Blocked by:** 02, 15

**Covers stories:** 1, 2, 11

**Status:** in progress. [Routing evidence](../astra-routing.md). The trusted lead persona is fixed. LEAD.md replaces routing guidance without changing the allowed agents or tools.

- [x] Instructions for the lead, written like the other prompts and replaceable in the same way: when to answer, when to start one job, when to split, and when to ask first.
- [x] A question is answered directly. A small change is one job for a fast agent. Separate requests are separate jobs. Steps that depend on each other are one job.
- [x] `delegate` takes `title` and `steps`, both optional, within the spec's definition budgets. Titles are plain words with no file names or code.
- [x] Agents mark a step as they begin it. Two ways are compared by tokens per job, and the cheaper one is used.
- [x] The lead says in one line what it started. Each job in that line opens it.
- [ ] Never more than four new jobs from one message without asking.
- [x] Tested with 20 written requests and fake replies for the mechanics. **With a real model only after the maintainer's yes:** the same 20, recording how many were split, answered or asked about rightly. At least 17 must be right.

**Notes:** The plan-by-talking flow (ADR-0037) stays for larger work and can be started from here.
