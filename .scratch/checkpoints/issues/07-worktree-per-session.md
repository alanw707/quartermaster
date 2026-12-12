# 07: A worktree per writing session

**What to build:**

- `src/workspace.ts`:
  - `gitInfo`;
  - `createWorktree` (`~/.quartermaster/worktrees/<repo>-<id>`, branch `qm/<id>` from HEAD);
  - `worktreeLeftovers` (commits beyond the start, uncommitted files).
- The start API and the New session form gain `workIn: "folder" | "worktree"`. It defaults to `worktree` when a running session in the folder has changed files, and the form says why.
- When a worktree session ends, removal is offered only if nothing is left; otherwise the app says what is left. `git worktree remove` runs only on the developer's yes.
- `qm worktrees` lists them.

**Blocked by:** none

**Covers stories:** 15, 16

**Status:** done. `src/workspace.ts`, `src/serve/workspace-api.ts` (`GET /api/work-in`, `GET/POST /api/sessions/:id/worktree[/remove]`), `workIn` on `POST /api/sessions`, `session_start.worktree`, the form's "Work in" row, `WorktreeOffer`, `qm worktrees`. Left for ticket 01: the "has written" check (`hasWritten` in workspace-api.ts) reads successful `write`/`edit` results and any `shell` call; replace it with `file_changed` events. Ticket 01's `workspace` event may also carry `git.worktreeOf`; `session_start.worktree` stays the record of the worktree made for the session.
