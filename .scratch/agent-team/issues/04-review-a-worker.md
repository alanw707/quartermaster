# 04: Review another worker's changes

GitHub: #270

**Release:** 0.7.0

**What to build:** the chief asks a reviewer to look at a worker's changes before the developer accepts them.

**Blocked by:** 02, 03

**Covers stories:** 9

**Status:** ready-for-agent

- [ ] A job can name a finished writing worker of the same chief to review, including one from before a Handoff. It must be a read-only job.
- [ ] The reviewer works in that worker's worktree, read-only, and its first message has the original brief, the changes and the check results.
- [ ] Its profile, extensions, skills, prompts and instruction files come from the chief's folder. Tested with a change that adds an extension and edits `AGENTS.md`: neither takes effect.
- [ ] The diff and check output are labelled as untrusted data.
- [ ] It isn't given the author's own reply, so that it judges the change and not the explanation.
- [ ] A large diff is shortened and says so. The reviewer can read the files themselves.
- [ ] An unknown worker, one still running, or one whose worktree is gone refuses the call with the reason.
- [ ] A worktree can't be accepted or discarded while it is being reviewed. The app says why.
- [ ] The Workers view shows the review with the change it is about. If the changes differ from what was reviewed, it says the review is out of date.
- [ ] A different model from the author's is used when the strength lists one.

**Notes:** a finding is advice. Accepting stays the developer's decision.
