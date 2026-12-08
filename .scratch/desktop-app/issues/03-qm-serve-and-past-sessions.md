# 03: `qm serve` with the app's guard, and past sessions in the page

**What to build:** `qm serve` starts the core as a local server that only the app can use (ADR-0010), and serves a small web page that lists past sessions and opens one: its conversation and its per-turn cost table, with the same figures as `qm sessions` and `qm cost`. This sets the pattern for the milestone: tests start the real `qm serve` with a known token against a temporary home and drive it with `fetch`; a few Playwright tests drive the page in installed Edge.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Covers stories:** 1 (the core side), 2, 3, 4, 5, 6, 7, 25, 26, 27, 28, 29, 30, 64, 65

- [ ] `qm serve` listens on 127.0.0.1 on a port the OS picks (or `--port`), and prints one JSON line on stdout with its address, the address the window should open (with the token in the fragment), and nothing secret beyond that address. `qm help` lists it.
- [ ] The token is random per launch; `QM_SERVE_TOKEN` sets it for tests. It is never written to a record or a log.
- [ ] Every API request needs `Authorization: Bearer <token>` (401 otherwise). A request whose `Host` is not the core's own address, or whose `Origin` is present and not the core's own, gets 403. The page's static files carry no data and are served without the token, but still with the `Host` check.
- [ ] `qm serve` exits when its stdin closes.
- [ ] API: list past sessions (id, start time, provider, model, folder, turns, cost per unit, notional kept apart) with the same figures as `qm sessions`; read one session's conversation (user messages, replies, tool calls and results, permissions, interrupts, warnings, in order); one session's per-turn cost table with the same figures as `qm cost`.
- [ ] A record with an incomplete last line opens with a notice in the response; a damaged record returns an error naming the line, and no conversation.
- [ ] The web page is bundled into the executable at build time and served by `qm serve`; the compiled `qm.exe` serves it with no files beside it. It reads the token from its fragment, keeps it in memory, and shows the session list and a session's conversation and cost table.
- [ ] Tests through the serve API: guard refusals (no token, wrong token, foreign `Origin`, foreign `Host`); listing and reading sessions recorded by real `qm run` sessions against the fake providers; figures equal to `qm sessions` and `qm cost` for the same records; an incomplete and a damaged record.
- [ ] Playwright is added as a dev dependency using installed Edge (`channel: "msedge"`, no browser download), with one test that opens the page with the token and sees a past session listed. A helper starts `qm serve` for tests and reads its address line.
- [ ] README says how to run `qm serve` and open the page during development.
