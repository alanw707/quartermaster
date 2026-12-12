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

**Status:** not started
