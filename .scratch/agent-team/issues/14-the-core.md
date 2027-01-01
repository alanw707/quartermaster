# 14: The core

GitHub: #289

**Release:** 0.6.0, [the command center](../command-center.md)

**What to build:** the globe from the prototype, showing the real state and light enough for any computer.

**Blocked by:** 13

**Covers stories:** 5, 10

**Status:** implemented. The native crowded fixture checks every state against the brightest gradient stop and verifies the canvas does not overlap either label. Minimum measured contrast was 6.85 to 1. `test/center-render.test.ts` exercises the shader through software WebGL. On Windows with the 0.5.66 shell and candidate core, six synthetic workers across two projects used 1.95% of one core in system mode (0.02% reduced motion) and 0.01% with GPU disabled. Six-second renderer samples followed a six-second warmup. No dropped characters or extra inference. Run scripts/bench-command-center.ts with QM_CLI set to the packaged executable and optionally QM_TEST_DISABLE_GPU=1.

- [x] The states and their order are as in the spec, read from ticket 13's module.
- [x] One light per job on its own orbit, up to six. Pointing at a job brightens its light. Past six, the panel has the rest.
- [x] Our own WebGL, no library. Loaded with the view and not before.
- [x] At most 30 frames a second. Stops when hidden, minimised or covered by another view, tested by counting frames.
- [x] Lowers its detail when frames are slow, twice, then stays still. Still also under reduced motion, without WebGL, or after the graphics context is lost. Nothing else on the page changes.
- [x] Under 5% of one processor core and no dropped typing on the test computer, and measured with the app's safe rendering mode (`app/src-tauri/src/graphics.rs`). Figures go in the pull request.
- [x] Hidden from screen readers. The sentence beside it says the same.
- [x] The name and sentence stay readable over the brightest points, at least 4.5 to 1.

**Notes:** Related: #134, graphics on weak computers.
