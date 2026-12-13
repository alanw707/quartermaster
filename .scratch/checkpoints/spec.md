# Spec: Checkpoints and workspace isolation (milestone eight)

Tickets 01–09 implemented. Ticket 10 has Codex and local desktop evidence. Additional real providers remain open. See the [roadmap](../roadmap.md) for current acceptance criteria.

Labels: ready-for-agent

## Problem Statement

Before two agents can write at once, I need to know whose changes I am looking at, and to undo one agent's work without losing anyone else's.

- **Nothing records what changed.** A session's `write` and `edit` calls are in its record. A file changed by a shell command is not, and neither is the state the folder was in when the session started.
- **Nothing can be undone.** Undoing means git, by hand, guessing which lines were the agent's.
- **Edits land on stale files.** `edit` and `write` change a file whatever happened to it since the model read it. Another session, or I, may have changed it in between, and that work is overwritten silently.
- **Sessions share one folder blind.** Two writing sessions in one checkout see each other's half-made changes. Nothing offers them separate worktrees, and nothing shows which branch or worktree a session works in.
- **HEAD moves under a session.** I commit, pull or switch branches while a session runs, and the model is never told.

## Solution

- **Checkpoints.**
  - Every change a session makes to a file is recorded as it happens: by `write`, by `edit`, or by a shell command. The record holds the file, its content before and after (as SHA-256), and the tool call that made it.
  - The contents live in a content-addressed store outside the project, written before the change, so they survive a crash.
  - The session's starting state (HEAD and the dirty files) is recorded too.
- **Restore by reverse patch.**
  - A file or a whole turn can be restored. The developer sees the diff, by file and hunk, before anything is written.
  - A restore reverse-applies the change's hunks onto the file as it is now, so edits made since by another session or the developer stay.
  - A hunk that no longer applies is a conflict. The file is left alone, and the conflict is shown until the developer decides.
- **No edit on a stale file.** `edit` and `write` refuse a file that changed since this session last read or wrote it.
- **HEAD moved.** At a turn's start, the model is told in a recorded notice when HEAD moved.
- **Worktrees.**
  - A new session in a git repository can work in a new worktree on its own branch. That becomes the default when another running session in the same folder is already writing.
  - The sidebar shows each folder's branch, its worktrees and its running sessions.

ADR-0021 records the central decisions: the store is our own, not git's; restore is a reverse patch, never an overwrite. See `.scratch/roadmap.md` for where this sits. Milestone nine (verification) and milestone ten (Chief and workers) build on it.

## User Stories

### Recording changes

1. As a developer, I want every file a session changes, by any tool, recorded with its content before and after, so that I can always see what a session did to my files.
2. As a developer, I want the folder's state when a session started (HEAD and my uncommitted files) recorded, so that a restore can return to the state I had, not only to the last commit.
3. As a developer, I want checkpoints kept outside my repository and away from git's branches, index and stash, so that checkpointing never shows up in or interferes with my git history.
4. As a developer, I want the changes made before a crash still restorable after I restart, so that a crash never costs me the ability to undo.
5. As a developer, I want a folder without git to be checkpointed for `write` and `edit`, and told plainly that shell changes are not tracked there, so that I know what I can undo.

### Seeing and restoring

6. As a developer, I want a Changes tab that lists each turn's changed files and shows their diffs by hunk, so that I can see whose changes I am looking at.
7. As a developer, I want to restore one file or one turn after seeing the resulting diff, so that undoing is deliberate.
8. As a developer, I want a restore to keep every edit made since, by another session or by me, so that undoing one agent never loses anyone else's work.
9. As a developer, I want a restore that cannot apply cleanly to leave the file alone and show me the conflict, so that nothing is ever overwritten silently.
10. As a developer, I want every restore recorded in the session it undid, so that the record says what was undone and when.
11. As a developer, I want `qm changes` and `qm restore` in the terminal, with the same preview and conflict rules, so that I can undo without the app.

### Stale files and HEAD

12. As a developer, I want `edit` and `write` to refuse a file that changed since the session last read it, telling the model to read it again, so that the agent never overwrites work it has not seen.
13. As a developer, I want the model told, in the open, when HEAD moved since its last turn, so that it does not work from a stale picture of the branch.

### Workspaces

14. As a developer, I want each folder in the sidebar to show its branch, whether it is a worktree, and which sessions are running in it, so that I know where each agent works.
15. As a developer, I want to start a session in a new worktree on its own branch, by default when another writing session already runs in the folder, so that two agents never write into one checkout by accident.
16. As a developer, I want to be offered the removal of a session's worktree when it ends with nothing left in it, and told what is left otherwise, so that worktrees never pile up and never vanish with work in them.

### The proof

17. As a developer, I want a test in which two sessions edit one project while I make an overlapping change, then the core restarts, then one session is restored: once where everything applies and the others' work survives, and once where it stops at a visible conflict. That way the guarantee is checked, not promised.

## Implementation Decisions

### The checkpoint store (`src/checkpoints/`)

- `CheckpointStore`:
  - `put(bytes) → sha256` (written once, atomically, with `replaceFile`);
  - `get(sha256)`;
  - `has(sha256)`.
- It is at `~/.quartermaster/checkpoints/<project id>/blobs/<sha256>`, where the project id is the SHA-256 of the folder's real path, or of the main worktree's path for a worktree.
- Binary files (a NUL in the first 8 KB) and files over 10 MB are not stored. Their events carry `stored: false`.

### Record events

- `file_changed { toolCallId, path, before: sha256 | null, after: sha256 | null, by: "write" | "edit" | "shell", stored, recovered? }`:
  - `null` means the file did not exist.
  - It is written right after the call's change, before its `tool_result`.
- `workspace { cwd, git?: { head, branch, worktreeOf? }, dirty: { path, sha256, stored }[] }`:
  - written right after `session_start`;
  - for a continued session, after `session_resumed`.
- `head_moved { from, to, commits: { sha, subject }[] }`:
  - recorded at a turn's start, before the developer's message;
  - sent to the model as a user-role notice marked `by: "quartermaster"`, which rebuilds from the record (ADR-0003, ADR-0013).
- `restored { turn?, toolCallIds, files: { path, result: "applied" | "conflict" | "skipped", before, after }[] }`.

### Capturing changes

- **`write` and `edit`:** the before-image is stored before the write, then the change is made with `replaceFile`, then the after-image is stored and `file_changed` recorded.
- **`shell` in a git repository:**
  - before the command, `git status --porcelain=v2 -z --untracked-files=all` and each listed file's SHA-256;
  - after, the same again;
  - a file whose hash changed, or that appeared or vanished, gets a `file_changed` with `by: "shell"`;
  - its before-image is the last known one: the session's earlier `file_changed`, its `workspace.dirty`, or `git show <head>:<path>` for a file that was clean.
- **`shell` outside git:** not tracked. `workspace.git` is absent, and the Changes tab and `qm changes` say that shell changes are not tracked here.
- **Ignored files** (`.gitignore`) are not scanned: build output never floods the record.

### The stale-file guard

- Every `read`, `write` and `edit` records the file's SHA-256 as the session last saw it. It is kept in memory and rebuilt from the record on continue: `read`'s result details gain `sha256`.
- Before `edit` or `write` changes an existing file, its current hash must equal the last one seen. Otherwise the tool fails: "<path> changed since you last read it. Read it again before changing it."
- `write` over an existing file never seen by this session fails the same way. A new file is allowed.

### Restore (`src/checkpoints/restore.ts`)

- `planRestore(changes) → { files: { path, current, result, hunks, conflicts }[] }` is pure. It takes the changes to undo, reads each file's current content, and reverse-applies each change's hunks with a three-way patch (before, after, current), using the `diff` package already in use.
- It writes nothing.
- `applyRestore(plan, choice)` writes only the files whose plan says `applied`, with `replaceFile` under `withFileLock`. It records `restored`.
- Conflicting files are never written. The app and CLI show:
  - the change (before → after);
  - the file now;
  - the conflicting hunks.
- Undoing a turn reverse-applies that turn's changes in reverse call order. Undoing a file undoes that file's changes in the chosen range.

### Worktrees (`src/workspace.ts`)

- `gitInfo(cwd)`: branch, HEAD, and whether it is a worktree and of which repository, from `git rev-parse` and `git worktree list --porcelain`.
- `createWorktree(repo, sessionShortId)`: `git worktree add -b qm/<id> <~/.quartermaster/worktrees/<repo>-<id>> HEAD`.
- Removal is offered only when there are no commits beyond the start and no changes. `git worktree remove` runs only on the developer's yes.
- The start API and the New session form gain `workIn: "folder" | "worktree"`.
  - The default is `worktree` when a running session in the folder has a `file_changed` event, otherwise `folder`.
  - The form says why the default is what it is.

### The app

- **A Changes tab in the drawer:**
  - turns with changed files, then files with hunk diffs (the existing `diff.tsx`);
  - "Restore file" and "Restore turn", each opening the preview;
  - the preview shows every file's resulting diff, or its conflict, and a confirm.
- **The sidebar's folder groups** show the branch and "worktree of …", with running sessions marked. A pencil marks a session that changed files in its current turn.
- **The Exchange:**
  - `head_moved` shows as a quiet line;
  - a refused stale edit is an ordinary failed card.

## Testing Decisions

- **Pure functions, unit-tested:**
  - `planRestore`: clean apply, conflict, a file created and a file deleted, changes in reverse order;
  - the shell scan's diff of two status snapshots;
  - the stale-file check.
- **Runner tests with the fake provider:**
  - `write`, `edit` and `shell` changes produce `file_changed` with stored blobs;
  - a stale `edit` is refused;
  - `head_moved` is recorded and rebuilt into the request (the rebuild check must pass, ADR-0013).
- **Crash:** a session killed mid-turn, recovered (ADR-0019), lists every change up to the kill, and the change in flight is reconciled as `recovered`.
- **The done-when test** (`test/checkpoints-isolation.test.ts`):
  1. Two sessions edit one temporary git repository, one in a worktree and one in the folder, over the fake provider.
  2. The test makes an overlapping change as the developer.
  3. `qm serve` restarts.
  4. One session's turn is restored.
  - **Path A** (the change does not overlap the restored hunks): the restore applies, and the other session's and the developer's edits survive byte for byte.
  - **Path B** (it does overlap): the restore stops with a conflict, and no file is written.
- **UI:** the Changes tab lists, previews and restores, and the New session form's worktree default follows a writing session. Both are Playwright tests, as before.
- **Not tested by unit tests:** git's own behaviour. It is exercised through a real `git` against temporary repositories.

## Out of Scope

- Merging a worktree's branch back: milestone ten integrates workers' work.
- Checkpoints for files outside the session's folder.
- Restoring a deleted session's changes.
- A timeline beyond the per-turn list.
- macOS and Linux.

## Further Notes

- `docs/adr/0021-checkpoints-are-our-own-and-restore-is-a-reverse-patch.md` is written in ticket 01.
- New GLOSSARY terms: **Checkpoint** (the recorded before and after of every change in a turn), **Restore** (the reverse patch of a checkpoint's changes onto the files as they are now) and **Stale-file guard**.
