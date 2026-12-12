# Milestone eight grilling: Checkpoints and workspace isolation

Started 2026-12-12 from the roadmap section of the same name. The developer asked for every grilling question to be answered with its default (the recommendation), so each round below gives the question, the options weighed, and the default taken. The spec (`spec.md`) is written from it.

## Facts found

- The core knows nothing of git. `git` appears only in prompts, the Git Bash finder and the version string.
- `write` and `edit` (`src/tools/write.ts`, `src/tools/edit.ts`) read and write files directly. Neither checks whether the file changed since the model last read it. `write` records the file's previous content on its `tool_call` (`previous`, `src/tools/previous.ts`) when it fits the cap.
- `shell` can change any file, and nothing records which.
- `src/file-update.ts` (commit aa69d82) gives atomic replacement (`replaceFile`) and a lock file (`withFileLock`), Windows-safe.
- The git stash stack is shared by every worktree of a repository. Another tool, or the developer, may push or pop it at any time.
- The session record is the source of truth (ADR-0003). Sessions are deleted by `qm delete` (ADR-0019).
- Milestone seven reserves ADR-0020 (masking). This milestone's ADR is 0021.
- Claude Code refuses an edit to a file modified since it was read. Codex and opencode keep per-turn snapshots outside git; opencode stores them in a private git object store. Claude Code's checkpoints cover its own edits only, not shell commands.

## Round 1: what a checkpoint is (answered: all defaults)

1. **Where checkpoints live.**
   - Options: git commits on a private ref; `git stash`; a store of our own.
   - **Default: a content-addressed store of our own**, outside the project: `~/.quartermaster/checkpoints/<project id>/blobs/<sha256>`. It works in a folder without git, never touches the developer's branches, index, stash or reflog, and survives a crash because blobs are written before a change is made. Git's stash is shared across worktrees and processes, so it is ruled out. A private ref would make `git gc` and the developer's tools see our objects.
2. **What "the starting state" is.**
   - Options: copy the whole tree at start; record HEAD and the dirty files.
   - **Default: HEAD plus the dirty files.** At session start, in a git repository, record HEAD's commit and every modified or untracked (not ignored) file's SHA-256, and store those files' blobs. Committed content can always be read back from git by its commit. Copying the whole tree would cost seconds and gigabytes on a large repository.
   - In a folder without git there is no HEAD. The baseline is taken lazily, file by file: a file's before-image is stored the first time the session changes it.
3. **The unit of change.**
   - Options: per turn; per tool call.
   - **Default: per tool call, grouped by turn.** Each change is recorded as a `file_changed` event (path, before SHA-256, after SHA-256, the tool call that made it) right after the call. A crash then loses at most the call in flight. A turn's checkpoint is its calls' changes.
4. **Changes made by `shell`.**
   - Options: ignore them, as Claude Code does; scan before and after each command.
   - **Default: scan around each command.** In a git repository, `git status --porcelain=v2 -z` plus a hash of each listed file before and after the command; a file that changed gets a `file_changed` event with `by: "shell"`. Its before-image is the last one known: from the baseline, an earlier change, or git's HEAD for a file that was clean.
   - In a folder without git, shell changes are not tracked. The session's facts say so, and so does the Changes view.
5. **Files not stored.** Binary files and files over 10 MB are recorded by hash and size only. Restoring them is refused, with the reason. Text is stored once per content (a SHA-256 blob), so an unchanged file costs nothing twice.

## Round 2: restoring without losing anyone's work (answered: all defaults)

6. **How a restore works.**
   - Options: overwrite with the before-image; reverse-apply the change's hunks.
   - **Default: reverse-apply the hunks**, as `git revert` does, onto the file as it is now. A hunk another session or the developer has since changed fails to apply. Overwriting would throw their edits away.
7. **A conflict.** When any hunk fails to apply, nothing is written to that file. The developer sees three panes: the change being undone (before → after), the file now, and the hunks that conflict. They choose:
   - leave the file;
   - take the result for the hunks that apply;
   - open the file in their editor.
   A restore of a turn applies its clean files only after the developer has seen every file's diff.
8. **Preview first, always.** Restoring a file or a turn shows the resulting diff by file and hunk first. Nothing is written until the developer confirms.
9. **Order.** Undoing turn 3 of 5 reverse-applies turn 3's hunks only. Later turns' changes to other lines stay. Changes to the same lines conflict.
10. **Recorded.** A restore is a recorded event in the session it undoes (`restored`): what was undone, which files were written, which were left in conflict. It is never a silent edit.

## Round 3: knowing whose changes you are looking at (answered: all defaults)

11. **Stale reads.** `edit` and `write` refuse when the file changed since this session last read or wrote it: "x.ts changed since you last read it. Read it again before changing it." The check uses the SHA-256 recorded at `read`, `write` and `edit`.
    - `write` over an existing file this session never read is refused too.
    - A new file is always allowed.
    - The refusal is an ordinary tool error, recorded as one.
12. **HEAD moved.** At each turn start, if HEAD differs from the last HEAD the session saw, a recorded notice goes to the model before the developer's message: "HEAD moved from abc123 to def456 (3 commits: …)". The Exchange shows it as a quiet line.
13. **Project view.**
    - The sidebar's folder groups show, for each folder or worktree:
      - its branch;
      - "worktree of <repo>" when it is one;
      - which of its sessions are running.
    - A session that has changed files this turn shows a pencil mark.
14. **A worktree per writing session.**
    - The New session form in a git repository offers "Work in: this folder / a new worktree".
    - The default is this folder, unless another running session in it has already changed files; then a new worktree is the default and the form says why.
    - A new worktree lives at `~/.quartermaster/worktrees/<repo>-<short id>`, outside the repository so its files never show in the main checkout's searches, on a new branch `qm/<short id>` from HEAD.
    - The session's facts name the worktree and branch.
15. **Cleaning up worktrees.**
    - When a session in a worktree ends, the app offers to remove the worktree if its branch has no commits beyond its start and no uncommitted changes. Otherwise it says what is left (commits, uncommitted files) and keeps it.
    - Nothing is deleted without the developer's yes.
    - `qm worktrees` lists them.

## Round 4: storage, crash, scope (answered: all defaults)

16. **After a crash.** Blobs are written before a change, and `file_changed` events right after it. A recovered session (ADR-0019) knows every change up to the crash. A call that crashed mid-change is reconciled at recovery: the file's current hash is compared with the call's before and after hashes, and the change is recorded as it is found, marked `recovered`.
17. **Retention.** Blobs are kept while any session record refers to them. `qm delete` removes blobs no remaining record refers to, through a reference index rebuilt from the records.
18. **CLI.** `qm changes <session> [--turn N]` prints the diff. `qm restore <session> --turn N [--file path]` previews it, asks, and restores, with the same conflict rules.
19. **Not in this milestone:**
    - automatic merging of worktree branches (milestone ten, Chief and workers, integrates);
    - checkpoints of folders outside the session's folder;
    - restore of deleted sessions;
    - a timeline UI beyond the per-turn list.
