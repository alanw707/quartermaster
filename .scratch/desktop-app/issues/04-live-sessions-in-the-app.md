# 04: Run sessions from the app

**What to build:** From the page, a developer starts a session by choosing a provider, a model (from the provider's listing, with its context limit), a project folder and a permission level, types messages, watches replies and tool calls stream in, sees each turn's tokens, cost, session total and context share, and ends the session. Several sessions can run at once. Permission prompts and interrupts arrive in ticket 05; until then sessions started from the app run at the level chosen, and a call that would ask is denied with the reason that no one could be asked.

**Blocked by:** 01, 02, 03

**Status:** ready-for-agent

**Covers stories:** 8, 9, 10, 11, 12, 17, 18, 19, 20, 21, 22, 23, 24

- [ ] API: list providers and, for one provider, its models and context limits (the same sources as `qm models`); a provider with no credentials returns an error that names the login command.
- [ ] API: start a session (provider, model, folder, permission level), which returns its id and record path; the folder must exist.
- [ ] API: a running session's event stream, newline-delimited JSON over a streamed response carrying the bearer token, with the events from ticket 02 plus session ended. A stream opened mid-session starts from the next event.
- [ ] API: send a message (refused while a turn is running); end a session (recorded with reason `user_exit`).
- [ ] When `qm serve` exits, each running session is ended with reason `app_closed`.
- [ ] No endpoint changes a running session's model (ADR-0008).
- [ ] The page has a new-session form and a live session view: streamed reply text, tool-call lines, the turn usage after each turn, warnings and failure lines in the CLI's words, and an end button. Running sessions appear in the session list and can be switched between.
- [ ] Tests through the serve API against the fake providers: a plain reply streamed as events; a tool call at `allow-edits` that writes a file; turn usage and a cost warning as events; a provider error's failure line; two sessions on the same fake provider at once, each record verifying and holding only its own requests; `app_closed` on stdin close; a missing login.
- [ ] One Playwright test starts a session from the form and sees a streamed reply and the turn usage.
