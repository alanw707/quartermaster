# 03: The stale-file guard

**What to build:**

- `read`, `write` and `edit` remember the SHA-256 they last saw for each file. `read`'s result details carry it, so a continued session rebuilds the memory from its record.
- `edit` and `write` refuse an existing file whose hash differs from the last seen, or that this session never saw: "<path> changed since you last read it. Read it again before changing it." A new file is always allowed.
- The tool descriptions in `prompts/tools/` say so. GLOSSARY: Stale-file guard.

**Blocked by:** 01

**Covers stories:** 12

**Status:** done (milestone-eight-core): `SeenFiles` (src/checkpoints/seen.ts) through `ToolContext.checkpoints.seen`, read's `details.fileSha256`, rebuilt from the record on continue; prompts and GLOSSARY updated.
