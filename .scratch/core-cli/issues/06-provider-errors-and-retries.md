# 06: Provider errors and retries, recorded

**What to build:** When the provider rejects a request or cannot be reached, the developer gets a clear message that says whether retrying makes sense. Failed and retried requests are written to the session record alongside successful ones, so the record shows everything that went over the wire.

**Blocked by:** 02

**Status:** done

**Covers stories:** 25, 36

- [x] A rejected request (bad key, unknown model, context too long) prints the provider's reason in plain words and does not retry.
- [x] A passing failure (rate limit, server error, dropped connection) is retried a small configurable number of times, with each attempt announced.
- [x] An unreachable provider prints a message that names the host and says that the request was not sent.
- [x] Every attempt, failed or not, is its own request event in the session record with its own hash, and each can be reprinted and verified.
- [x] A request that exceeds the model's context window fails with a message that says so; nothing is compacted (ADR-0002).
- [x] Tests cover a retry that then succeeds, a rejection, and an unreachable server.

## Comments

**2026-12-08, done.** Tests are in `test/retry.test.ts` (8 tests).

Where the retry loop lives: `src/retry.ts`, part of the provider gateway. `retryRequests` wraps the global `fetch` for the model's base URL, outside the wrapper that records requests (`captureRequests`), so every attempt is a new `fetch` call that gets its own `request` event, number and hash. `watchRequests` in `src/gateway.ts` installs both when given an `AttemptReporter`. The SDK's own retries stay at zero.

Policy:

- Passing, retried: 408, 409, 429, any 5xx (529 is Anthropic's "overloaded"), a dropped connection (fetch throws, e.g. ECONNRESET) and an unreachable host (ECONNREFUSED, ENOTFOUND and the like).
- Rejected, never retried: every other 4xx. 401, 403, 404 and context-too-long (400 or 413 whose message matches "prompt is too long" and similar) get a line of advice.
- Settings, read from the environment at session start: `QM_MAX_RETRIES` (default 3 retries, so 4 attempts), `QM_RETRY_BASE_MS` (default 1000; wait before retry k is base × 2^(k-1)), `QM_RETRY_MAX_WAIT_MS` (default 60000; caps every wait, including one asked for by `retry-after-ms` or `retry-after`, in seconds or as a date). No command-line flag yet, to keep `cli.ts` edits small.
- A failure after the reply has begun to stream is not retried: part of the reply has been shown and recorded. Pi records it as an `assistant_message` with `stopReason: "error"`; no `request_failed` event is written for it. The message says it was cut off partway and to send the message again.
- An abort of the request's signal during a wait stops retrying at once (for ticket 05's interrupt).

Printed output (stderr): each retry is announced as `qm: request N failed: <status type: provider's reason | connection dropped | could not reach host; the request was not sent>. This is <kind>, which may pass; retrying in Xs (retry k of n).` When a turn ends in an error, the runner prints one `qm: the provider request failed...` line from `AttemptLog.explain`, saying whether it was rejected (and that it was not retried) or gave up after n attempts.

Two new record event types, each written right after the `request` event it is about:

- `request_failed`: `{ request, status, errorType, message, code, retryable, sent, contextTooLong }`. `status` is null when no response came, and `code` then holds the network error code. `sent: false` means the host could not be reached, so the bytes never left the machine; the `request` event is still written (it is written before sending) and still rebuilds and verifies.
- `request_retry`: `{ request, retry, of, waitMs, waitFrom, retryAfterMs }`. `waitFrom` is `"retry-after"` or `"backoff"`.

Tests that list event types should filter, since these appear between `request` and `assistant_message`. A failed request carries no usage, so the meter adds nothing for it.

Fake provider additions (`test/fake-provider.ts`): script fields `status`, `errorType`, `errorMessage`, `retryAfter` (an Anthropic error body with that status), `drop` (connection closed before any response), `dropMidStream` (closed after the chunks), and a helper `failure({...})` that fills in empty `chunks`. Bun prints the fake's dropped-stream errors to the test output; that is expected noise.

Ticket 10, Copilot 401 and token renewal: a Copilot token that expires mid-session answers 401, which this ticket treats as a rejection. The hook belongs in `retryRequests`: on a 401, ask the gateway to renew the token (an optional `renew?: () => Promise<Record<string, string> | undefined>` in its options, returning fresh auth headers), and if it does, send once more at once with those headers merged into `init.headers`, not counted as a retry. That send passes through `captureRequests`, so it is a new recorded request; the reporter should still write a `request_failed` for the 401 and a `request_retry` with a new `waitFrom` such as `"renewed-token"`. The new token must be added to the secrets `watchRequests` passes to `captureRequests`. Ticket 10 should also check whether Copilot's error bodies fit `fromResponse` (it reads `error.type`/`error.message`, then `message`, then a string `error`).
