# 04: A safe rename

**What to build:** Edits from the language server, one permission prompt with per-file diffs, applied through checkpoints; passes `tsc` on the fixture.

**Blocked by:** 01, milestone eight 01

**Covers stories:** 3

**Status:** done (one prompt with a diff per file; `file_changed` `by: "rename"` per file; nothing written when a file changed after the prompt; `tsc` passes on the fixture after)

2026-12-12 · Regression found with an external save in an unopened caller. The 59f9609 desktop refreshed caller positions, rejected a stale approval after another caller was added, previewed three files and restored them exactly after restart. Run `bun scripts/check-desktop-rename.ts` with QM_CLI pointing to the extracted CLI next to the desktop executable. See the [Windows evaluation](../../evaluation.md) for the scope and performance cost.
