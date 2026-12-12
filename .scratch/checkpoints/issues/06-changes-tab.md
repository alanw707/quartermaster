# 06: The Changes tab

**What to build:**

- A Changes tab in the drawer lists the current session's turns with changed files, then each file's hunks, using `diff.tsx`.
- "Restore file" and "Restore turn" open a preview of every file's result or conflict. A conflict shows the change, the file now and the conflicting hunks.
- It confirms before writing. Conflicting files are never written.
- In a folder without git, the tab says that shell changes are not tracked.

**Blocked by:** 05

**Covers stories:** 6, 7, 9

**Status:** not started
