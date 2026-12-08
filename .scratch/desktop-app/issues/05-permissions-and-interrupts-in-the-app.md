# 05: Permission prompts and interrupts in the app

**What to build:** When a session started from the app asks before a write, edit or command, the page shows the call with allow and deny buttons; the answer goes back to the core, is recorded, and a denied call is reported to the model as denied, exactly as on the command line. An interrupt button stops the running turn: the stream is aborted, a running command is killed, a waiting prompt is denied, and the turn is recorded as interrupted.

**Blocked by:** 04

**Status:** ready-for-agent

**Covers stories:** 13, 14, 15, 16

- [ ] The event stream carries `permission asked` with an id and the same description the CLI shows, and `permission decided` once answered.
- [ ] API: answer a waiting permission prompt (allow or deny), refused for an unknown or already answered id; the `permission` event in the record is the same as the CLI writes.
- [ ] API: interrupt a running turn, with the outcomes the CLI has (interrupted, already, idle); the `interrupt` event is recorded before anything is stopped.
- [ ] The page shows the prompt with allow and deny buttons and an interrupt button while a turn runs.
- [ ] Tests through the serve API: a write allowed and done; a command denied and the model told it was denied; an interrupt during a streamed reply; an interrupt while a prompt waits; an interrupt during a long shell command that kills it.
- [ ] One Playwright test allows a write from the page and sees the tool result.
