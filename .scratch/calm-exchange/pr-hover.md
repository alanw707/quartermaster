## Summary

```diff
 Folder heading
-  height follows text until hover reveals taller actions
+  minimum height matches the 1.5rem action buttons
   branch and worktree label
   session rows
```

Keep the full title width at rest, without shifting sessions when rename and remove appear.

## Evidence

- **Before:** Edge measured 20.296875 → 24 px on hover. The first session moved from y=326.53125 to 330.234375.
  **After:** The same browser regression test verifies unchanged heading, metadata and session geometry through hover, pointer exit and keyboard focus.
- Local typecheck and affected tests passed.

## Merge Danger

**Door:** two-way

**Blast Radius:** Sidebar

The resting heading now reserves the same height as its buttons. No changes to hover visibility, touch or actions.