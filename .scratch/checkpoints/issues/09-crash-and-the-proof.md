# 09: After a crash, and the done-when test

**What to build:**

- A recovered session reconciles the call in flight: it compares the file's current hash with that call's before and after hashes, and records the change as found, marked `recovered`.
- `test/checkpoints-isolation.test.ts`:
  1. Two sessions edit one temporary git repository, one in a worktree and one in the folder.
  2. The test makes an overlapping developer change.
  3. `qm serve` restarts.
  4. A turn is restored: path A applies and keeps the others' work byte for byte; path B stops at a conflict with no file written.
- `qm delete` removes blobs no remaining record refers to.

**Blocked by:** 02, 05, 07

**Covers stories:** 4, 17

**Status:** not started
