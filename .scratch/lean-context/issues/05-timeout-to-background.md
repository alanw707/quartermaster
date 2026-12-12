# 05: A timed-out command moves to the background

**What to build:** spec section 6. Jobs, the `job` tool, four at most, ended with the session; one line in the Exchange.

**Blocked by:** 03

**Status:** ready-for-agent

- [ ] A command past its timeout keeps running; `job` with `wait` returns its exit code and the output since the last poll.
- [ ] Ending the session kills every job's process tree.
- [ ] A fifth timeout kills the command and says why.
