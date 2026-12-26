## Summary

```diff
 Trash confirmation → check open session draft
-  draftImage.value → wrong receiver → throws when text is empty
+  draftImages.value.length → warn when attachments exist
```

Use the same attachment list for the close-tab guard. Remove the invalid single-image accessor. No changes to deletion, confirmation requirements or worker selection.

## Evidence

- **Before:** The new Edge regression test timed out waiting for Delete session? on an open idle session. Two additional sandbox runs with 127 workers threw before the dialog appeared.
  **After:** Empty and image-only drafts both open confirmation. Cancel retains the session and screenshot. The sandbox with 127 workers passed with and without explicit worker selection.
- Typecheck, 79 affected tests and the separate image-only close-tab test passed.

## Merge Danger

**Door:** two-way

**Blast Radius:** UI

Restores the existing confirmation and discard warnings. No automatic deletion or data migration.