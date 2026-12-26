## Summary

```diff
 Inspector → Usage
+  Output profile (loaded only on expansion)
+    Reported output | turns with local estimates
+    Assistant text | edit, write and other tool arguments
+    Repeated edit boundaries | failed requests and scheduled retries
   Cost by worker
+    Chief, workers, tree total and individual output counts
```

Phase 1 of intelligent optimization: find avoidable generation before changing model behavior. The profile uses the existing request-list projection and returns counts only. Character counts are not billed tokens. Matching nonblank lines at both ends of an edit are a cue to look for shorter unique matches, not guaranteed waste.

## Evidence

- **Before:** Usage showed turn totals but not the size of the tool payload or how much edit context was repeated.
  **After:** The browser fixture shows 30 reported output tokens separately from 16 assistant text characters. Two workers contribute 200 output tokens. A narrow-screen retry fixture shows one failed request and one scheduled retry.
- **Before:** No test for double-counting overlapping edit boundaries.
  **After:** Four synthetic edits report five matching boundary lines, excluding blank and interior lines. Nested workers and local estimates have separate coverage.
- `bun run typecheck` passed; `bun run test:affected` passed (111 tests, 11 files). Two independent reviews informed naming, serialization, edit overlap and retry visibility.

## Merge Danger

**Door:** two-way

Read-only. No record migration, pricing, prompting, thinking effort or execution changes.

**Blast Radius:** Inspector

Opening the profile scans one session's indexed messages. Worker payloads and retries stay in their own profiles. Hidden reasoning is not inferred. Matched input/output benchmarks and actual generation changes are follow-ups; 40% is a target, not a measured saving.