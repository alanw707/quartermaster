## Summary

Sidebar preference saves apply successful snapshots in order. A failed rename leaves a successfully saved pin visible and does not block a retry.

## Evidence

- **Before:** A held pin response was ignored after a concurrent rename returned HTTP 500.
- **After:** Isolated Edge regression verifies the saved pin remains visible, the rename error preserves the draft, and retry succeeds.

## Merge Danger

**Door:** Two-way. **Blast Radius:** Sidebar preferences in a single client. No persistence format change.
