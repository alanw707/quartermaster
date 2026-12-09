# 03: The automatic trigger and its settings

**What to build:** After a turn whose context share is at or past `handoff.contextShare`, the runner drafts a Handoff before reading the next message, as `/handoff` does. The setting is read from `config.json` under `handoff`, apart from the context warning, and `null` turns the automatic trigger off. A session whose context limit is unknown says so once at start: only `/handoff` will work.

**Blocked by:** 02

**Status:** not started

**Covers stories:** 1, 2, 3, 5, 6

- [ ] `handoff.contextShare` (default 0.8, a number from 0 to 1, or `null` for off) is read and checked as `warnings` is today, naming the file when it is wrong.
- [ ] The check runs only after a turn ends, never between the tool calls inside a turn.
- [ ] Past the share, the drafting turn runs at once, and the CLI shows that the Handoff was triggered by the context share, with the figure.
- [ ] `warnings.contextShare` still warns on its own, so warning at 0.7 and handing off at 0.85 works.
- [ ] With no known context limit, session start prints once that the automatic Handoff is off and `/handoff` still works, and the trigger never fires.
- [ ] Tests through `qm run`: the trigger fires after the turn that passes the share and not before; `null` turns it off; an invalid setting is refused; the unknown-limit notice.
