# 05: A timed-out command moves to the background

**What to build:** spec section 6. Jobs, the `job` tool, four at most, ended with the session; one line in the Exchange.

**Blocked by:** 03

**Status:** done (the Exchange line is left to do)

- [x] A command past its timeout keeps running; `job` with `wait` returns its exit code and the output since the last poll.
- [x] Ending the session kills every job's process tree.
- [x] A fifth timeout kills the command and says why.
- [ ] The Exchange shows a running job as one line in the Working Line's place (spec section 6). Not built here: the chat panel is being redesigned on `milestone-six`, and the line belongs with that work.

**Notes:**

- The `job` tool is sent right after the built-ins when the shell tool is on. It needs no permission: it starts nothing, and what it stops the developer already allowed.
- A continued session whose record has no `job` tool gets no jobs: its timed-out command is stopped, as when it started (ADR-0006).
- A job outlives an interrupt of the turn. Only `job` with `stop`, or the session's end, stops it.
- The result at the timeout carries the output so far; each `job` call carries only what came since the last one.
- Tool definitions grow by about 420 characters; the budget is 4,450.
