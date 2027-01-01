# 14: The core

GitHub: #289

**Release:** 0.6.0, [the command center](../command-center.md)

**What to build:** the globe from the prototype, showing the real state and light enough for any computer.

**Blocked by:** 13

**Covers stories:** 5, 10

**Status:** in progress. `test/center-render.test.ts` exercises the shader through software WebGL. Native CPU and safe-mode measurements are pending.

- [x] The states and their order are as in the spec, read from ticket 13's module.
- [x] One light per job on its own orbit, up to six. Pointing at a job brightens its light. Past six, the panel has the rest.
- [x] Our own WebGL, no library. Loaded with the view and not before.
- [ ] At most 30 frames a second. Stops when hidden, minimised or covered by another view, tested by counting frames.
- [ ] Lowers its detail when frames are slow, twice, then stays still. Still also under reduced motion, without WebGL, or after the graphics context is lost. Nothing else on the page changes.
- [ ] Under 5% of one processor core and no dropped typing on the test computer, and measured with the app's safe rendering mode (`app/src-tauri/src/graphics.rs`). Figures go in the pull request.
- [x] Hidden from screen readers. The sentence beside it says the same.
- [ ] The name and sentence stay readable over the brightest points, at least 4.5 to 1.

**Notes:** Related: #134, graphics on weak computers.
