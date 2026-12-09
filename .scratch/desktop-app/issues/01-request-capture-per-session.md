# 01: Request capture per session

**What to build:** Two sessions can run at once in one process, on the same provider, and each session's record holds only its own requests, failed attempts, retries and response usage. Today each session wraps the process-wide `fetch` for its provider's base address, so a second session on the same provider would record the first one's requests too. The capture, retry and response-scan wrappers become installed once and route each request to the session whose turn sent it, through an async context set around the turn. This is a prefactor for `qm serve`; the command line behaves exactly as before.

**Blocked by:** None (can start immediately)

**Status:** done

**Covers stories:** 20, 21

- [x] Two sessions started in one process against the same fake provider, with turns that overlap in time, each write a record whose requests all verify and include none of the other session's requests.
- [x] Failed attempts and retries are recorded in the session that made them, and a credential renewal in one session does not appear in the other.
- [x] Usage read from responses (the response scan) is reported to the session that made the request.
- [x] Requests made outside any session's turn (model listings, logins, token renewal before a session starts) are not captured, as today.
- [x] Every existing test passes unchanged.
- [x] The test drives two in-process sessions through the runner's public interface against the fake provider (the CLI cannot run two sessions in one process yet); ticket 04 proves the same thing again through `qm serve`.

## Comments

- The global `fetch` is now replaced once per process by a router (`src/request-routing.ts`) that looks up the running turn's fetch in an `AsyncLocalStorage` and falls back to the real `fetch` outside any turn. `captureRequests`, `retryRequests` and `scanResponses` no longer touch `globalThis.fetch`: each takes an inner fetch and returns a wrapped one, so a session's chain is plain composition, built in `Connection.watch`.
- `Connection.watch` now also returns `within(work)`. The runner's only change is running `runAgentLoop` inside `this.responses.within(...)`. Anything that must reach the provider as part of a turn has to stay inside that call, or its requests go out unrecorded. A `Connection` is still one per session: `watch` keeps per-session state (the attempt log for refused requests), so `qm serve` must call `connect` once per session.
- Surprising: with the old per-session global wrappers, overlapping turns did not merely mix records. A session's `settled()` waited on the other session's still-streaming response, so overlapping turns deadlocked until Bun's 10-second idle timeout.
- Test: `test/concurrent-sessions.test.ts` drives two in-process `Session`s against the Anthropic fake (overlapping turns, a 500 and its retry) and the Copilot fake (usage scan without cached counts, a 401 renewal in one session, a provider request outside any turn). It sets `process.env` (QM_HOME, base URLs) and restores it after each test.
