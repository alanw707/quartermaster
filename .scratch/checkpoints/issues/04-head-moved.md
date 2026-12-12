# 04: HEAD moved

**What to build:**

- At each turn's start in a git repository, compare HEAD with the last HEAD the session saw.
- When it moved, record `head_moved { from, to, commits }` and send it as a user-role notice marked `by: "quartermaster"`, before the developer's message. The rebuild check must pass (ADR-0013).
- The Exchange shows it as a quiet line. `qm run` prints it.

**Blocked by:** 01 (the `workspace` event)

**Covers stories:** 13

**Status:** done (milestone-eight-core): `head_moved` recorded and sent `by: "quartermaster"` (`notice: "head_moved"`), told as a RunnerEvent, a quiet line in the Exchange, printed by `qm run`.
