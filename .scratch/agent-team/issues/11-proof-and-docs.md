# 11: Proof and docs for 0.7.0

GitHub: #277

**Release:** 0.7.0

**What to build:** evidence that the parts work together, and docs a developer can follow.

**Blocked by:** 01 to 10, and 12

**Covers stories:** all

**Status:** ready-for-agent

- [ ] One test through `qm serve`: four different agents on at least two models. An explorer and a researcher report, a developer writes, a reviewer finds a fault, the developer agent is sent back and fixes it, the change is accepted and committed, its worktree goes, and the command center shows one finished job.
- [ ] The same test shows a refused tool, and an unaccepted change that is still there afterwards.
- [ ] A custom agent that extends a built-in works from a project file, a user file and an extension.
- [ ] **Comparison, only after the maintainer's yes: it uses paid model quota.** The same 4 to 6 mixed tasks, several times each, with a single session, workers without agents and workers with them. Say the expected cost first. Record checks passed, cost, time, jobs given to the wrong agent, and real against false review findings. Judge it by the pass line in the spec, and publish the result either way. A built-in that doesn't earn its place ships turned off.
- [ ] The guide has a section on agents: the ten built-ins, changing one, adding one, turning them off, reading the Agents figures, and a worked example.
- [ ] `docs/architecture.md` and the glossary have Agent profile and Strength.
- [ ] A new ADR for profiles, strengths and clean-up. ADR-0023, ADR-0026 and ADR-0031 point to what it changes.
- [ ] Checked on a built desktop app with crowded data, in light and dark, by a reviewer who didn't write it. The maintainer gives their own score.

**Notes:** releasing is separate and needs the maintainer's yes.
