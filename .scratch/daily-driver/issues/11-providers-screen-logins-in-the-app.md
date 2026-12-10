# 11: The Providers screen: logins in the app

**What to build:** A Providers screen listing each provider's login state, with login and logout, driving the engine's existing flows through `qm serve`:
- **Copilot:** shows the device code and the address, then waits.
- **Codex:** opens the browser and the core serves the callback, with paste-the-address as the fallback.
- **Anthropic:** takes a pasted key.

The 409 "run `qm login`" answers in the app become a link to this screen.

**Blocked by:** 05, 08

**Status:** done

**Covers stories:** 43

- [x] Routes: `GET /api/providers` (gains each provider's login state), `POST /api/providers/:name/login` (starts a flow and returns what to show), `GET` the flow's progress, `POST` the pasted key or address, and `POST /api/providers/:name/logout`.
- [x] No secret is ever sent back to the page. A pasted Anthropic key travels page → core only.
- [x] A login started in the app and one started with `qm login` at the same time cannot corrupt `credentials.json`. Writes are atomic, and the last one wins.
- [x] Every call a login makes appears in the network log (ticket 05).
- [x] Playwright tests against the fake login servers: each of the three flows, logout, and a 409 linking to the screen.

## Comments

**2026-12-09, done.** New: `test/serve-logins.test.ts` (7 tests over HTTP) and `test/ui-providers.test.ts` (5 Playwright tests, added to `bun run test:ui`). `test/serve-providers.test.ts`'s first test now checks only `name` and `login` of each entry, since entries gained fields.

### What was built, where

**Core.**
- `src/serve/logins.ts`: `Logins`, the app's login flows. It drives the engine's own `loginCopilot` and `loginCodex` and stores the Anthropic key with `setCredential`, as `qm login` does; nothing is reimplemented. At most one flow per provider; starting a new one cancels (and awaits) the one before, so Codex's callback port is free again. `qm serve`'s stop cancels every waiting flow.
- `src/serve/providers-api.ts`: the routes below; `addProviderRoutes(router, logins)`. `src/serve/server.ts` makes one `Logins` per core.
- `src/copilot.ts`, `src/codex.ts`: `loginCopilot` and `loginCodex` take an optional `signal` (the app's Cancel). Aborting stops the polling or the wait for the browser, closes Codex's callback server, and stores nothing. `qm login` passes none, so it is unchanged.
- `src/browser.ts`: `openInBrowser(url)`, moved out of `codex-commands.ts` (which still opens only at a terminal). Never under `QM_NO_BROWSER`; only `http(s)` addresses.
- `src/credentials.ts`: atomic, locked writes (below).

**Page.**
- `ui/views/providers.tsx`: the screen; `ui/state/providers.ts`: its state (`ProvidersState`), polling a waiting flow every 500 ms until it ends.
- Route `{ view: "providers", provider? }` in `ui/state/route.ts` and `app.tsx`. `provider` is the one a login link came for: its panel is scrolled to and marked `focused`.
- `ui/components/sidebar.tsx`: a footer under the session groups with a **Providers** button (ticket 12 can put Settings beside it).
- `ui/components/login-link.tsx`: `ProblemText`, a problem's text plus, when it names `Run: qm login <provider>`, a link "Log in to <provider> on the Providers screen". `ProblemLine` (every form's problem line: new session, Handoff panel, live view, Continue) and the page's error view use it. The core's 409 bodies keep their `login` field; the page reads the message because `api.ts` keeps only `error`, and every 409 message names the command (a serve test checks that).

### Routes

All under the existing token and Host/Origin checks. `:name` is `anthropic`, `copilot` or `codex`; any other answers 404.

- `GET /api/providers` → `{ providers: [{ name, login, method, loggedIn, enterpriseDomain?, flow }] }`. `login` is still the command (`qm login <name>`); `method` is `key`, `device-code` or `browser`; `loggedIn` whether the store holds a login of that kind; `enterpriseDomain` only for a Copilot Enterprise login; `flow` the latest LoginView or `null`.
- `POST /api/providers/:name/login` `{ enterprise? }` (Copilot only, a GitHub Enterprise domain; body optional) → LoginView, once there is something to show (or the flow already failed).
- `GET /api/providers/:name/login` → LoginView; 404 when none was started since the core began.
- `POST /api/providers/:name/login/paste` `{ text }` → LoginView. Anthropic: the key, stored at once (`done`). Codex: the address the browser ended on, or the code; the answer waits up to 5 s for the token swap, so it is usually already `done`. Text with a space or no code is 400, so a slip does not spend the sign-in. Copilot: 400. No flow waiting: 409.
- `POST /api/providers/:name/login/open` → LoginView: the core opens the waiting flow's own address (Copilot's verification address, Codex's sign-in address) in the browser. It never opens an address the page gives.
- `POST /api/providers/:name/login/cancel` → LoginView (`cancelled`); 404 when none was started.
- `POST /api/providers/:name/logout` → `{ provider, removed }`, after cancelling any waiting flow.

A **LoginView** is `{ provider, method, state, show?, error?, started, ended? }`, `state` one of `waiting`, `done`, `failed`, `cancelled`. `show` is present only while waiting:
- `{ kind: "key" }`;
- `{ kind: "device-code", userCode, verificationUri }`;
- `{ kind: "browser", url, callback, listening, opened }`: the sign-in address, the core's callback address, false when the callback port was taken (only a paste can finish it), true when the core asked the browser to open `url`.

`error` is the engine's own message (`CopilotError`/`CodexError`), as `qm login` prints it.

### Secrets

- **What reaches the page:** login state as a boolean, Copilot's Enterprise domain, the user code and verification address, Codex's sign-in and callback addresses. Never a token, key, refresh token, account id, GitHub's device code or the PKCE verifier. The tests collect every JSON answer the page (or the HTTP client) got and the page's HTML, and check none contains any token, key, device code, authorization code or account id the fakes issued, nor the pasted key.
- **A pasted Anthropic key** goes from the password field to `POST …/login/paste` to `setCredential` and nowhere else: not into a LoginView, an error, the network log or stderr (a test checks the core's stderr). The page clears the field as it posts and keeps no copy.
- **Codex's sign-in address** carries the PKCE challenge and the `state` value. It is the address the developer must open, as `qm login codex` prints it, so it is shown; the verifier stays in the core.

### `credentials.json`

Every change (`setCredential`, `removeCredential`, which every login, logout and token renewal uses) is made under a lock file `credentials.json.lock` (created exclusively; a lock older than 10 s is taken as left by a dead process). Inside it the store is re-read, changed, written to a uniquely named temporary file and renamed over the store. So a reader never sees half a file, a write for one provider never loses another's, and of two writes for one provider the last wins. Windows' brief `EPERM`/`EBUSY` on a rename or read over a file another process has open are retried. A test runs a Copilot login and Anthropic keys in the app, Anthropic logins and a Codex login with `qm login`, all at once, and finds every provider stored and no temporary or lock file left.

### Network log

The flows are the engine's, so every call goes through `networkFetch` as `qm login`'s do: Copilot `login` (device code, each poll) and `token exchange`; Codex `login` (the code swapped for tokens). Tests check them in `GET /api/network` after logins made in the app, and that the log holds no secret. The browser's visit to the sign-in page is not a call `qm` makes, so it is not logged (as in ticket 05).

### Decisions

- **The browser is opened by the core**, not the page: a link in the Tauri window would navigate the window itself. The page has an "Open the address in the browser" button, which asks the core to open the flow's own address. Copilot's address is not opened unasked (the developer needs the code first), matching `qm login copilot`.
- **Anthropic is a flow too** (`show: { kind: "key" }`), so all three take the same routes; its key form is not polled.
- **Progress is polled**, not streamed: a login waits seconds to minutes, and a poll every 500 ms while one waits is simpler than another event stream.
- **One flow per provider in the core**, not per window: a second "Log in" replaces the first, which is what a developer pressing it again means.
- **A finished flow stays** as the provider's `flow` until the next login, so the screen can say "Logged in to …" or show the failure after a reload.
- `fake-codex.ts`'s `env` now includes `QM_NO_BROWSER`, so no test can open the real browser from `qm serve`.
- Button and label names avoid the substrings older tests match (`Start`, `Show`, `Send`, `Provider`, `Model`, `Message`).
