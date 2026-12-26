## Summary

```text
Sidebar open   → collapse chevron in the sidebar header
Sidebar closed → expand chevron at the left edge of the tab bar
```

One larger desktop toggle with a quiet chevron. Focus follows the control when it moves; narrow-screen navigation is unchanged.

## Evidence

- **Before:** Two desktop controls collapsed the same sidebar. **After:** The browser test checks one control in each state and verifies keyboard focus after collapsing and reopening.
- Typecheck and all 90 affected tests passed.

## Merge Danger

**Door:** Two-way. No preference migration.

**Blast Radius:** Desktop sidebar and tab-bar controls.
