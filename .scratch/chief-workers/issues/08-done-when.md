# 08: The done-when test

**What to build:** `test/workers.test.ts`: two workers finish independent parts, a third is cancelled without losing work, the Combined view shows diff, checks and total cost, and accepting both gives a verified combined state.

**Blocked by:** 05, 06, 07

**Covers stories:** all

**Status:** done (2026-12-11). `test/workers.test.ts`, through `qm serve` (HTTP API and the chief's stream) in a temp git repository whose check is a real `bun test` suite (`format: "bun"`): three writing workers at once; two finish independent parts with their diffs and verified checks; the third is cancelled through the cancel route while its request is held, its worktree, branch, record and partial work kept; the Combined view shows diffs, verdicts, costs and no conflicts, the tree its four sessions and total; both accepts (plan, apply) put both changes in the chief's folder byte for byte and the chief's checks after them verify; the cancelled worker plans cleanly, then is discarded (worktree and branch gone); every record passes the rebuild check. No bugs found.
