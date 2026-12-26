## Summary

```text
Sidebar   → folder → session · date → nested workers
Top gear  → Sessions / New session / Settings
Settings  → General / Providers / Suggestions
```

Keep titles on one line. Show row actions on hover or focus, and retain visible controls on touch. The changed-files pencil is replaced by tooltip and accessible text. Keep version and update notices in the sidebar.

## Evidence

- **Before:** Two lines per session, repeated row controls, and three permanent footer links. **After:** A browser test checks a desktop session row fits within 36px and the footer contains no navigation links.
- Browser coverage exercises Escape dismissal, navigation through Settings, keyboard deletion, pinning, rename and changed-file information.
- Typecheck, 103 affected tests in a clean test environment, and 14 additional worker, dialog, Combined and update tests passed.

## Merge Danger

**Door:** Two-way. Existing routes, session records and preferences remain intact.

**Blast Radius:** Navigation. Users now reach Providers and Suggestions via the top gear → Settings. Independent of the sidebar collapse control in #79.
