# Milestone fourteen, Browser integration and visual verification: grilling

Started 2026-12-12 from the roadmap section. Every question was answered with its default (the recommendation), at the developer's request.

## Facts found

- The test suite already drives the installed Edge through Playwright (`playwright-core`, `channel: "msedge"`); qm ships no browser.
- Checks and acceptance criteria exist from milestone nine; evidence attaches to a verdict.

## Questions (answered: all defaults)

1. **Which browser.** Default: The installed Edge, launched by Playwright in a fresh profile per session (never the developer's own profile or cookies), headless by default, visible on request.
2. **Scope.** Default: The developer approves origins per session (`browser.origins`, default `http://localhost:*` and `http://127.0.0.1:*`); navigation elsewhere is refused and recorded. No downloads, no file uploads outside the session's folder, no credentials typed by the model.
3. **Tools.** Default: One resident tool `browser { action: open | click | type | screenshot | console | snapshot, … }`, present when `browser.enabled`. Screenshots are stored as files and shown in the Exchange; the model gets an accessibility snapshot (text) by default and a screenshot only when it asks.
4. **Visual checks.** Default: A check (milestone nine) may be `kind: "visual"`: a script of browser steps with expected text or a screenshot compared to a stored baseline with a pixel threshold. A difference fails the check with both images as evidence.
5. **Evidence.** Default: Screenshots and console errors attach to the acceptance criterion or check they support, in the record and the Checks tab.
