# 05: The network log

**What to build:** Every call to a provider other than a model request goes through one wrapper around `fetch`. That covers logins, token refreshes, Copilot's token exchange and model listings. The wrapper appends a line to `~/.quartermaster/network.jsonl`:
- time and method;
- the URL, with secret query values masked;
- status, duration and response size;
- which feature made the call.

Headers and bodies are never written. Model requests stay in session records and are not duplicated.

**Blocked by:** None (can start immediately)

**Status:** done

**Covers stories:** 25, 26 (core and `qm serve`)

- [x] Every `fetch` in `src/` outside the model-request path goes through the wrapper. A test fails if a new direct `fetch` appears (a grep over `src/`).
- [x] Query values for keys like `code`, `token`, `key`, `secret`, `state` and `code_verifier` are replaced with `***`. Nothing from an `Authorization` header or a body is ever written.
- [x] A failed call (network error, timeout) is logged with its error instead of a status.
- [x] `GET /api/network?limit=&before=` returns entries newest first, for the app (ticket 12).
- [x] Tests:
  - a Copilot login, a Codex login and a model listing against the fake servers;
  - the log has each call;
  - a scan of the log finds none of the fakes' tokens, keys or codes.

## Comments

**2026-12-09, done.**

What was built:

- **The wrapper** is `networkFetch(call, url, init)` in `src/network-log.ts`, with `call = { provider, feature }`. It calls the real `fetch` beneath the session routing (`unroutedFetch()`, new in `src/request-routing.ts`), so a call made inside a turn (a Copilot token renewed just before a request) still never enters a session record. It reads the response body in full, appends one line to `~/.quartermaster/network.jsonl` (`networkLogPath()`, under `QM_HOME`), and returns a copy of the response with the same status, headers, body and `url`. The responses it carries are small JSON, so reading them whole costs nothing and gives the true size and duration.
- **Its callers** are the `request()` helpers in `src/copilot.ts` and `src/codex.ts`, which held the only non-model `fetch` calls in `src/`. The gateway's and `model-list.ts`'s listings go through them. Features logged: Copilot `login` (the device code and its polls), `token exchange` (at login and at each renewal), `model listing`; Codex `login` (the authorization code swapped for tokens), `token refresh`, `model listing`.
- **A line** is `{ time, provider, feature, method, url, status?, durationMs, bytes?, error? }`. `time` is when the call started (ISO 8601). `durationMs` runs to the last byte of the body, or to the failure. A failed call (no connection, timeout, abort) has `error` (`"timed out"`, `"aborted"` or the error's message) and no `status` or `bytes`. It is logged, and the error is rethrown unchanged. A body that breaks off after the status has both `status` and `error`.
- **Masking** (`maskUrl`): any query parameter whose name matches `code|token|key|secret|state|verifier|password|passwd|signature|^sig$|assertion|credential|auth` (case ignored) has its value replaced with `***`. A user and password in the address are removed, and the fragment is dropped. Text that is not an address becomes `***`. Headers and bodies are never written. In an error message the raw address is replaced by the masked one.
- **`GET /api/network?limit=&before=`** is in `src/serve/network-api.ts`, for tickets 11 and 12:

  ```
  { entries: [{ id, time, provider, feature, method, url, status?, durationMs, bytes?, error? }], next: number | null }
  ```

  Entries are newest first. `id` is the entry's line number in `network.jsonl`, counted from 0. It never changes, as the file is only appended to. `before=<id>` gives only older entries: pass the answer's `next` as `before` for the next page (`null` when there is none). `limit` is 1 to 1000, 100 when absent; anything else answers 400. The reader is `readNetworkLog({ limit, before })` in `src/network-log.ts`. The route sits under the usual token and Host/Origin checks.
- **Tests** are in `test/network-log.test.ts`:
  - a Copilot login and model listing, and a Codex login, token refresh and model listing, over `qm login`/`qm models` against the fakes, with each call logged and checked in order;
  - a listing against a closed port, logged with its error and no status;
  - a timeout, and the response copy, in process;
  - a Copilot session whose token is revoked mid-session: the renewal is in the log and not in the record, and no chat request is in the log;
  - `GET /api/network` newest first, paged by `next`, 400 on bad parameters, 401 without the token, and a listing made by `qm serve` itself logged;
  - every test scans the log for every token, key, device code, user code, authorization code and account id the fakes issued.
- **The grep test** ("no other fetch") scans `src/`, comments removed, for a call to `fetch(`, `globalThis.fetch`, `Bun.fetch`, `unroutedFetch(`, `new WebSocket`/`XMLHttpRequest`/`EventSource`, and imports of `node:http`, `node:https`, `node:net` and `node:tls`. A method named `fetch` with a body (a server's handler) is not a call. Only `network-log.ts` (`unroutedFetch(`) and `request-routing.ts` (where the routing is installed) are exempt. The model-request wrappers (`requests.ts`, `retry.ts`, `response-scan.ts`) call the `fetch` handed to them, so they pass without an exemption.

Decisions:

- **`provider` and `feature` are separate fields** rather than one string, so the app can filter by provider.
- **Copilot's exchange at login is logged as `token exchange`**, not `login`, since it is the same call as each renewal. The device code and its polls are `login`.
- **The log is never trimmed or rotated** in this ticket. Lines are a few hundred bytes and calls are few (a login, a listing per new session, a renewal every half hour of a Copilot session), so it grows slowly. `readNetworkLog` reads the whole file each time for the same reason. Rotation can come if it is ever needed.
- **A log that cannot be written does not fail the call.** `qm` says so once on stderr. A login should not fail because the disk is full.
- **`maskUrl` errs towards masking**: names containing `auth` or `key` are masked even when harmless. The Codex listing's `client_version` is kept, as a test checks.
- `GLOSSARY.md` gains **Network Log**.
- The browser's visit to the Codex sign-in page is not a call `qm` makes, so it is not logged. The address `qm` prints for it is unchanged.
