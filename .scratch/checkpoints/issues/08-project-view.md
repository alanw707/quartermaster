# 08: Branch, worktree and sessions per folder

**What to build:**

- The sidebar's folder groups show the branch, "worktree of <repo>", and the running sessions.
- A pencil marks a session that changed files in its current turn, taken from `file_changed` events.

**As built:** the core reads each folder's git facts (`foldersGit`, src/workspace.ts) and the list's stream tells them as a `folders` event after its snapshot and when a session in a folder starts or ends. Nothing polls: a branch switched outside Quartermaster shows at the next such event, or when the page loads again. The pencil is the stream's `status.writing`, set when the live session's record gets a `file_changed` event and cleared as its next turn starts.

**Blocked by:** 01, 07

**Covers stories:** 14

**Status:** done
