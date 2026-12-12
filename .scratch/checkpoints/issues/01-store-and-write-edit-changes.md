# 01: The checkpoint store, and changes by write and edit

**What to build:**

- `src/checkpoints/store.ts`:
  - `CheckpointStore` (`put`, `get`, `has`) over `~/.quartermaster/checkpoints/<project id>/blobs/<sha256>`, written atomically with `replaceFile`;
  - binary files and files over 10 MB are not stored (`stored: false`).
- **The `file_changed` event:** `write` and `edit` store the before-image, change the file with `replaceFile`, store the after-image, then record `file_changed { toolCallId, path, before, after, by, stored }` before the `tool_result`.
- **The `workspace` event** after `session_start` (and after `session_resumed`): the folder and, in a git repository, HEAD, the branch, and every dirty file's hash, with its blob stored.
- ADR-0021, "Checkpoints are our own, and restore is a reverse patch". GLOSSARY: Checkpoint.

**Blocked by:** none

**Covers stories:** 1, 2, 3, 5 (write/edit)

**Status:** done (milestone-eight-core): store, write/edit checkpoints, `file_changed`, `workspace`, ADR-0021, GLOSSARY Checkpoint.
