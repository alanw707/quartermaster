## Summary

```diff
- package.json, tauri.conf.json, Cargo.toml, Cargo.lock: 0.4.28
+ package.json, tauri.conf.json, Cargo.toml, Cargo.lock: 0.4.29
```

Version only. Includes #83 (output profile), #84 (opt-in compact calls and adaptive effort, evaluation gate), #87 (stable folder hover), #89 (first-scroll performance).

## Evidence

- **Before:** GitHub and npm latest were 0.4.28.
  **After:** `bun run version --tag v0.4.29` passes; tree `8df3b45b556ee43a61b1c473241411c2b89718ca` matches the isolated Windows build and smoke candidate.
- Installer build, packaged desktop smoke with local fixtures, typecheck and both local npm packs passed. Publication requires the full local and remote checks to pass.

## Merge Danger

**Door:** two-way before publication; published npm versions cannot be reused.

**Blast Radius:** Release

Merging does not publish. Pushing the version tag runs the gated release workflow.
