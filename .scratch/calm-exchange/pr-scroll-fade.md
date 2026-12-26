## Summary

```diff
 Exchange when scrolled away from the bottom
-  CSS linear gradient
+  theme background through a 1×32 alpha mask
   Jump to latest and scrolling behavior unchanged
```

## Evidence

- **Before:** The 2,000-entry test measured 111–118 ms worst frames against a 50 ms limit. Edge tracing showed a long GPU task while the renderer thread was mostly idle. Hiding Jump to latest did not fix it; removing the fade did.
  **After:** The unchanged `test/ui-performance.test.ts` passed three times on the compiled 0.4.29 candidate, worst scrolling frame 7 ms each time. No threshold or fixture changes.
- Sampled red-channel values down the rendered fade: 5 → 69 → 133 → 197 → 251 on white; 250 → 192 → 133 → 74 → 25 on dark. Both preserve the gradual transition.

## Merge Danger

**Door:** two-way

**Blast Radius:** Exchange

CSS only, no network request or runtime logic. The existing browser performance test covers this path.