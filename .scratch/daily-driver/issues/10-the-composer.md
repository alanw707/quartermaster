# 10: The composer

**What to build:** A multi-line composer:
- Enter sends, and Shift+Enter adds a new line.
- `@` completes file paths in the session's folder from a `qm serve` route. The mention is sent as the path text.
- ↑ in an empty composer walks back through this session's earlier messages.
- `/` opens slash-command completion: `/handoff` and `/end` now, with milestone five adding more.

**Blocked by:** 08

**Status:** todo

**Covers stories:** 39–42

- [ ] `GET /api/sessions/:id/files?prefix=` returns up to 50 matching paths, respecting `.gitignore` (the matcher from ticket 03 if it has landed, else a simple one replaced later).
- [ ] Completion menus work by keyboard alone: ↑/↓, Tab or Enter to pick, Esc to close.
- [ ] Slash commands come from one list the core serves, so milestone five's commands appear without page changes.
- [ ] While a turn runs, the composer stays editable, but Send waits; steering is milestone five.
- [ ] Playwright tests:
  - Shift+Enter makes a new line;
  - `@` completion;
  - ↑ history;
  - `/handoff` from the composer drafting a Handoff.
