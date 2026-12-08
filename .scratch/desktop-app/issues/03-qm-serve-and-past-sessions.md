# 03: `qm serve` with the app's guard, and past sessions in the page

**What to build:** `qm serve` starts the core as a local server that only the app can use (ADR-0010), and serves a small web page that lists past sessions and opens one: its conversation and its per-turn cost table, with the same figures as `qm sessions` and `qm cost`. This sets the pattern for the milestone: tests start the real `qm serve` with a known token against a temporary home and drive it with `fetch`; a few Playwright tests drive the page in installed Edge.

**Blocked by:** None (can start immediately)

**Status:** done

**Covers stories:** 1 (the core side), 2, 3, 4, 5, 6, 7, 25, 26, 27, 28, 29, 30, 64, 65

- [x] `qm serve` listens on 127.0.0.1 on a port the OS picks (or `--port`), and prints one JSON line on stdout with its address, the address the window should open (with the token in the fragment), and nothing secret beyond that address. `qm help` lists it.
- [x] The token is random per launch; `QM_SERVE_TOKEN` sets it for tests. It is never written to a record or a log.
- [x] Every API request needs `Authorization: Bearer <token>` (401 otherwise). A request whose `Host` is not the core's own address, or whose `Origin` is present and not the core's own, gets 403. The page's static files carry no data and are served without the token, but still with the `Host` check.
- [x] `qm serve` exits when its stdin closes.
- [x] API: list past sessions (id, start time, provider, model, folder, turns, cost per unit, notional kept apart) with the same figures as `qm sessions`; read one session's conversation (user messages, replies, tool calls and results, permissions, interrupts, warnings, in order); one session's per-turn cost table with the same figures as `qm cost`.
- [x] A record with an incomplete last line opens with a notice in the response; a damaged record returns an error naming the line, and no conversation.
- [x] The web page is bundled into the executable at build time and served by `qm serve`; the compiled `qm.exe` serves it with no files beside it. It reads the token from its fragment, keeps it in memory, and shows the session list and a session's conversation and cost table.
- [x] Tests through the serve API: guard refusals (no token, wrong token, foreign `Origin`, foreign `Host`); listing and reading sessions recorded by real `qm run` sessions against the fake providers; figures equal to `qm sessions` and `qm cost` for the same records; an incomplete and a damaged record.
- [x] Playwright is added as a dev dependency using installed Edge (`channel: "msedge"`, no browser download), with one test that opens the page with the token and sees a past session listed. A helper starts `qm serve` for tests and reads its address line.
- [x] README says how to run `qm serve` and open the page during development.

## Comments

Notes for later tickets.

**Layout.** `src/serve/server.ts` (the guard, static files, `startCore`, `serve`), `src/serve/router.ts` (the router), `src/serve/sessions-api.ts` (the past-session endpoints), `src/serve/bundle-ui.ts` (the page bundler, run as a macro), `src/conversation.ts` (the conversation view, a pure function of a record's events). `src/sessions.ts` now has data functions (`sessionList`, `costReport`, `costRow`, `listEntry`, `summarise`) under the text ones, so `qm sessions` / `qm cost` and the API lay out the very same values. `record.ts` gained `DamagedRecordError` (with `line`); its message is unchanged. The page is in `ui/` (`main.ts` views, `api.ts` token and fetch, `dom.ts` element helpers, `style.css`, `index.html`), typechecked by `ui/tsconfig.json` (DOM lib) as part of `bun run typecheck`.

**Address line.** `{"address":"http://127.0.0.1:<port>","open":"http://127.0.0.1:<port>/#token=<token>"}`, one line on stdout, then nothing more on stdout. The page takes the token from the fragment, removes it from the address bar with `history.replaceState`, and sends `Authorization: Bearer <token>`.

**Guard order.** Host must be exactly `127.0.0.1:<port>` (`localhost` is refused) → 403; an `Origin` present and not `http://127.0.0.1:<port>` → 403; then paths not under `/api/` are the static page (no token); everything under `/api/` needs the bearer token → 401. An uncaught handler error is 500 `{ error }` and logged to stderr without headers. Unknown API path → 404, known path with another method → 405.

**API so far** (all GET, JSON):
- `/api/sessions` → `{ dir, sessions: SessionListEntry[], totals: CostTotal[], unpriced: {provider, sessions, text}[] }`. `SessionListEntry` = `{ id, started?, provider?, model?, cwd?, turns, status: "ended"|"interrupted", endReason?, cost: Cost|null, costText, countedLocally, cacheUnreported }`. `CostTotal` = `{ provider, unit, notional, cost, sessions, countedLocally, cacheUnreported, text }`, one per provider × unit × real/notional. `costText` and `text` are exactly what `qm sessions` prints.
- `/api/sessions/:id` → `{ session: SessionListEntry, notice?, conversation: ConversationItem[] }`. Items carry `time` and `kind`: `user {text}`, `reply {text, stopReason?, errorMessage?}` (a reply that is only a tool call is left out; its `tool_call` follows), `tool_call {toolCallId, name, arguments}`, `permission {toolCallId, name, decision, by}`, `tool_result {toolCallId, name, text, isError}`, `interrupt {turn, during?, toolCallId?}`, `warning {warning?, turn?, text}` (`warning` is the warning's kind), `turn_usage {turn, tokens, costText, context}`, `session_end {reason}`.
- `/api/sessions/:id/cost` → `{ session, turns: CostRow[], total: {tokens, cost, costText}, notes: string[] }`, `CostRow` = `{ turn, tokens, cost, costText, countedLocally, cacheUnreported }`; text as `qm cost` prints it.
- `:id` is a session id or a unique prefix; anything not `[A-Za-z0-9_-]+` is 404. Unknown → 404 `{error}`. A torn last line gives `notice` (and a `notes` entry on the cost table); a damaged record is 422 `{ error: "...damaged at line N...", line: N }` with nothing from the record. Use `openRecord(id)` from `sessions-api.ts` in new endpoints to get the same reading rules.

**Adding an endpoint.** Write `addXRoutes(router: Router)` in its own module under `src/serve/`, and call it in `apiRouter()` in `server.ts`. Handlers get `{ request, url, params }` and return a `Response` (`json(body, status)` helps); throw `ApiError(status, message, details)` for an error answer. A streaming endpoint is a handler returning `new Response(readableStream, { headers: { "content-type": "application/x-ndjson" } })`; `idleTimeout` is already 0 so long streams are not cut. `router.post(...)` exists for the write endpoints. `serve()` currently just waits for stdin to close and then stops the server; ticket 04 should end running sessions (`app_closed`) there before `core.stop()`.

**Testing pattern.** `serve(box, env?, token?)` in `test/harness.ts` starts the real `qm serve` (source, or `QM_CLI`) in a sandbox with `QM_SERVE_TOKEN`, reads the address line, and returns `{ address, open, token, child, api(path, init), json(path), stop() }`; `api` adds the bearer header unless one is given, `json` fails on non-200, `stop` closes stdin and returns the exit code. Records are made by real `qm run` sessions against the fake providers (see `test/serve-sessions.test.ts`); wait 1.1 s between sessions as session ids carry the start second. A foreign `Host` needs `node:http` (`rawGet` in `test/serve.test.ts`), as fetch sets its own.

**UI tests.** Playwright's library (`playwright-core`) runs fine under Bun, so the UI tests are ordinary `bun test` files (`test/ui.test.ts`) using `chromium.launch({ channel: "msedge" })` and the same harness and fakes; `bun run test:ui` runs them alone, and `test:exe` runs them against `qm.exe`. No `@playwright/test` runner and no browser download.

**Adding a page view.** In `ui/main.ts`, write a `showX()` that fetches with `api(path)` and calls `show(...elements)` built with `el`/`link`/`table` (text only, never innerHTML); navigate with `link(text, () => run(showX))`. `run` shows a view's error in the page instead of blanking it. For streams, use `fetch` with the bearer header (see `ui/api.ts`) and read the body's reader line by line.

**Bundling.** `bundle-ui.ts` is imported `with { type: "macro" }`: it runs `bun build ui/main.ts` in a child process (Bun.build cannot run inside a macro) and returns the strings, which `bun build --compile` inlines into `qm.exe`. From source it runs when `server.ts` loads (about 100 ms). Serving more static files means adding them to `bundleUi()` and to `STATIC` in `server.ts`.
