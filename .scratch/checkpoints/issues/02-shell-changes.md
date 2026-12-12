# 02: Changes made by shell commands

**What to build:**

- In a git repository, `shell` takes a status snapshot before and after each command:
  - `git status --porcelain=v2 -z --untracked-files=all`, plus each listed file's SHA-256;
  - ignored files are skipped.
- Every file whose hash changed, appeared or vanished gets a `file_changed` with `by: "shell"`. Its before-image is the last one known: an earlier change, `workspace.dirty`, or `git show <head>:<path>`.
- Outside git, nothing is scanned. The session's facts say that shell changes are not tracked here.
- `diffSnapshots(before, after)` is pure and unit-tested.

**Blocked by:** 01

**Covers stories:** 1, 5

**Status:** not started
