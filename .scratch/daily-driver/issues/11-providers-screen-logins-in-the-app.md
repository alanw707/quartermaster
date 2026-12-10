# 11: The Providers screen: logins in the app

**What to build:** A Providers screen listing each provider's login state, with login and logout, driving the engine's existing flows through `qm serve`:
- **Copilot:** shows the device code and the address, then waits.
- **Codex:** opens the browser and the core serves the callback, with paste-the-address as the fallback.
- **Anthropic:** takes a pasted key.

The 409 "run `qm login`" answers in the app become a link to this screen.

**Blocked by:** 05, 08

**Status:** todo

**Covers stories:** 43

- [ ] Routes: `GET /api/providers` (gains each provider's login state), `POST /api/providers/:name/login` (starts a flow and returns what to show), `GET` the flow's progress, `POST` the pasted key or address, and `POST /api/providers/:name/logout`.
- [ ] No secret is ever sent back to the page. A pasted Anthropic key travels page → core only.
- [ ] A login started in the app and one started with `qm login` at the same time cannot corrupt `credentials.json`. Writes are atomic, and the last one wins.
- [ ] Every call a login makes appears in the network log (ticket 05).
- [ ] Playwright tests against the fake login servers: each of the three flows, logout, and a 409 linking to the screen.
