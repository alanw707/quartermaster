# Checkpoints are our own, and restore is a reverse patch

Before two agents write at once, the developer has to see whose changes they are looking at and undo one agent's work without losing anyone else's. Nothing recorded what a session changed, and undoing meant git by hand.

## Decisions

- **A content-addressed store of our own.** Every content a session's changes need to be undone is kept once, by its SHA-256, at `<home>/checkpoints/<project id>/blobs/<sha256>` (`src/checkpoints/store.ts`). The project id is the SHA-256 of the main worktree's path in a git repository, so a repository's worktrees share one store, and of the folder's real path outside git.
  - It works in a folder without git.
  - It never touches the developer's branches, index, stash, reflog or objects.
  - A blob is written atomically (`replaceFile`) and before the change it belongs to, so a crash never leaves a recorded change whose contents are lost. A `write` or `edit` cut off by a crash is reconciled at recovery: the file now is compared with the call's before and after, and a change found is recorded as `file_changed { recovered: true }` (`src/checkpoints/recover.ts`, ticket 09).
  - Binary files (a NUL in the first 8 KB) and files over 10 MB are hashed, not stored. Their events say `stored: false`, and restoring them is refused with the reason.
- **Changes are record events, per tool call.** `write` and `edit` store the file's content before and after, replace the file, and report the change in their result's `details.change`. The runner records it as `file_changed { toolCallId, path, before, after, by, stored }` right before the call's `tool_result` (`null` for a file that did not exist). A turn's checkpoint is its calls' changes. New calls record `logicalTurn` so separately billed parts of a fallback stay together. Older records infer a split from a usage event followed immediately by a fallback switch. `shell` changes are found by a git status scan around each command, in a git repository only, and recorded the same way with `by: "shell"` (`src/checkpoints/shell-scan.ts`, ticket 02).
- **A job's changes are found by the calls that observe it.** A shell command that runs on as a job (milestone seven) keeps writing after its call returns. While one runs, the scan keeps its last snapshot and wraps the `job` tool too: a `job` call's before is that snapshot, so what the job wrote between calls is recorded with the `job` call's id, `by: "job"`; a `shell` call made meanwhile records the same, `by: "job"`, ahead of its own changes. When the session ends, after its jobs are stopped, one last scan (`ShellScan.finish`) records what they wrote since as `file_changed` with no `toolCallId`, before `session_end`; `changesOf` gives it the id `session-end` and the turn of the last tool call before it, so it shows and restores with the turn that started the job. Once no job is known to run the snapshot is dropped, so an edit the developer makes between calls is blamed on a job only while one runs.
- **The starting state is HEAD plus the dirty files.** A `workspace { cwd, git?: { head, branch, worktreeOf? }, dirty }` event follows `session_start` (after `started_from` when there is one, which must stay the second event) and every `session_resumed`. Each modified or untracked file that git does not ignore is hashed and stored. Committed content can always be read back from git by its commit, so the tree is never copied.
- **Restore reverse-applies the change's hunks onto the file as it is now**, as `git revert` does, with a three-way patch of before, after and current. If the current bytes differ from the recorded result, each reversed hunk needs unique whole-line context in both versions and the intermediate result. Restore, partial Restore and worker acceptance share that test. A hunk with missing or ambiguous context is a conflict and the file is left alone and the conflict shown until the developer decides. A restore is previewed first and recorded as `restored` in the session it undoes (ticket 05).

## Considered Options

- **Git commits on a private ref.** Rejected: `git gc`, `git log --all` and the developer's tools would see our objects, and a folder without git would have no checkpoints.
- **`git stash`.** Rejected: the stash stack is shared by every worktree and process of a repository; another tool or the developer may push or pop it at any time.
- **Copying the whole tree at session start.** Rejected: seconds and gigabytes on a large repository, for content git already holds.
- **Restore by writing the before-image back.** Rejected: it throws away every edit made since by another session or the developer, which is the one thing a restore must never do.

## Consequences

- `file_changed` and `workspace` are not messages: they change nothing sent, and the rebuild check (ADR-0013) passes as before.
- The store grows with every content a session changes. `qm delete` removes the blobs of the deleted session's project that no record, live or trashed, refers to and that are over an hour old (`src/checkpoints/gc.ts`): a trashed session still restores whole, and a running session's contents stored before their event is written are never taken. A record that cannot be read stops the collection.
- A restore can stop at a conflict where an overwrite would have "worked". That is the point: nothing is overwritten silently.
- Shell changes are tracked only in a git repository; outside git the Changes view and `qm changes` say so.

## Update on 12 December 2026

A developer can select the matching hunks in a conflicted file after inspecting the exact diff. This requires a continuous chain of stored text edits and unambiguous context. Restore rechecks the file under its lock and records a partial application. Conflicting hunks remain for manual review.

Before a shell command in Git, shell_checkpoint identifies the dirty files, index sizes and branch state in the local store. Collection protects them while the call is unanswered. On continuation after a crash, shell_review records observed differences only when the checkout and checkpoint still match. The interval may include edits by the developer. The CLI and Changes drawer show these differences separately. They never enter file_changed, Restore or worker acceptance. Missing evidence prompts a manual review.
