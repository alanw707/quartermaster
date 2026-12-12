# 04: A safe rename

**What to build:** Edits from the language server, one permission prompt with per-file diffs, applied through checkpoints; passes `tsc` on the fixture.

**Blocked by:** 01, milestone eight 01

**Covers stories:** 3

**Status:** done (one prompt with a diff per file; `file_changed` `by: "rename"` per file; nothing written when a file changed after the prompt; `tsc` passes on the fixture after)
