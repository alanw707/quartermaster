# 20: Proof and docs for 0.6.0

GitHub: #295

**Release:** 0.6.0, [the command center](../command-center.md)

**What to build:** evidence that the command center works, is cheap enough and is worth being the start screen.

**Blocked by:** 02, 03, 12 to 19

**Covers stories:** all

**Status:** released in PR #297. The npm-installed 0.6.0 package passed the native GPU-disabled smoke test with 0.009% of one CPU core and eight initial requests, with none added while idle. Keep the current start screen. Independent screen-reader feedback and the maintainer score remain open.

With six workers running, three native WebView2 trials over the same 80-line message gave median typing times of 83.5 ms in Command center and 86.6 ms in Sessions. Scrolling over 61 frames took 430.6 ms in both. These include automation overhead and measure one computer. Use QM_COMPARE=1 with scripts/bench-command-center.ts. The 0.5.66 host was verified against the release manifest before pairing with the candidate sidecar.

- [x] One test through `qm serve`: a message with three requests starts three jobs. One finishes, one asks, one fails. A question is answered while the others run. One change is accepted and one undone.
- [x] The same test shows no model request while only waiting.
- [x] [24 runs and role breakdown](../astra-command-center.md). **Comparison, only after the maintainer's yes: it uses paid model quota.** The same 4 tasks in an ordinary session and through the command center, 3 times each. Say the expected cost first. Record tokens, cost, time and checks passed. The lead's overhead is published with it.
- [ ] Pass line: no fewer checks passed, and no more than 25% extra tokens on single jobs. Over that, it ships but is not the start screen.
- [ ] Crowded data from the spec, by keyboard, with a screen reader, at 200% zoom and at 320 px, by a reviewer who didn't build it.
  - Run `bun scripts/review-command-center.ts --manual` on Windows with `QM_CLI` pointing to a packaged qm.exe next to its matching quartermaster.exe. Use a test machine with the repo dependencies installed. The script creates disposable projects, a local scripted provider and synthetic display messages. Enter in the terminal closes the fixture.
  - Automated WebView2 checks measured 51 named buttons and a minimum core label contrast of 6.85 to 1. No horizontal page overflow at 1440 px, 200% CSS zoom or 320 px. Starting the 12 jobs made 12 scripted requests. Navigation and inspection added none.
  - Independent reviewer checklist with Narrator or NVDA and the keyboard only. Locate all three requests and both failed jobs, distinguish the projects, read a complete command, deny it, reach another request, then use Focus and return to the draft. Repeat at 200% and narrow width. Record the reader version, any unclear announcements, unreachable actions or lost focus, and the maintainer's separate score.
- [x] Typing and scrolling speed are no worse than today with six jobs running.
- [x] Tried on an installed build, on a computer without a graphics card or in safe rendering mode.
- [x] The guide opens with the command center. Screenshots use made-up data.
- [ ] The maintainer scores it. At 8 or more it becomes the start screen for new installs, and others are offered it once.

**Notes:** Releasing is separate and needs the maintainer's yes.
