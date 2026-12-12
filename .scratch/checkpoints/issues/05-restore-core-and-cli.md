# 05: Restore, in the core and the terminal

**What to build:**

- `planRestore` (pure) reverse-applies the chosen changes' hunks onto each file as it is now, with a three-way patch, and returns applied or conflict per file, with the hunks.
- `applyRestore` writes only the files that applied, with `replaceFile` under `withFileLock`, and records `restored` in the session.
- `qm changes <session> [--turn N]` prints the diff. `qm restore <session> --turn N [--file path]` shows the plan, asks, and restores. Conflicting files are listed and left alone.
- GLOSSARY: Restore.

**Blocked by:** 01

**Covers stories:** 7, 8, 9, 10, 11

**Status:** not started
