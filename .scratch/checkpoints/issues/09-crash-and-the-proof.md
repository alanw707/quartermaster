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

**Status:** done (2026-12-11).

- Recovery: `src/checkpoints/recover.ts` (`reconcileCall`), called from the runner's `answerCutOffCalls`; each cut-off `write` or `edit` is reconciled before its synthetic `tool_result`. Before: the stale-file guard's hash for the file, else the record's last image (a `file_changed` after, a `workspace` dirty file, HEAD's content), else null. After: `write`'s content, or `edit` applied to the before blob. The file now equal to after, or to anything but before, is recorded as `file_changed { recovered: true }` with its contents stored; equal to before, nothing. Shell calls in flight are not reconciled: the scan's snapshot before the command is in memory only, so nothing says reliably what the folder was; a change a cut-off command made shows as the developer's. Tests: `test/recover-changes.test.ts`.
- Blobs: `src/checkpoints/gc.ts` finds the blobs of a project no live or trashed record names (`file_changed`, `workspace` dirty, `restored`) and older than an hour (a running session stores contents before it records them). The delete hook is in: `deleteSession` calls `collectAfterDelete` once, after the record moves to the trash (agreed with the milestone-seven session; trashed records count as still referring, ADR-0019). Tests: `test/checkpoint-gc.test.ts`, through `qm sessions delete` too.
- The done-when test: `test/checkpoints-isolation.test.ts`.
