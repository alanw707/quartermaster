# 05: Interrupt a turn; survive a crash

**What to build:** A developer can interrupt a running turn, whether the model is streaming or a command is running, and the session record says the turn was interrupted. A session whose process dies leaves a record that is readable up to its last event.

**Blocked by:** 04

**Status:** ready-for-agent

**Covers stories:** 13, 14, 37

- [ ] Ctrl+C during a streaming reply stops the turn, keeps the session open, and returns to the prompt.
- [ ] Ctrl+C during a shell command stops the command and its child processes on Windows.
- [ ] An interrupted turn is recorded as interrupted, with whatever partial reply had arrived.
- [ ] The next turn after an interruption sends a valid request, and its rebuild still verifies against its hash.
- [ ] Killing the `qm` process mid-turn leaves a session record that every reading command can open; a torn last line is ignored with a notice.
- [ ] Tests cover an interrupted stream and a killed process.
