# 03: Output over the cap goes to a file

**What to build:** spec section 4. The rule `preview` replaces `cap` for new sessions: head and tail lines, totals, the full output's path. A failed result keeps more tail. grep, find and ls notices gain the path. `read` and `grep` of the session's own outputs folder need no permission prompt.

**Blocked by:** 01, 02

**Status:** ready-for-agent

- [ ] A 100,000-character failed build: the model sees the error from the tail, and the path.
- [ ] The model reads the path with `read` without a prompt; a write to it is refused.
- [ ] Replay: `preview` against `cap` on the fixture, saving recorded in the PR.
