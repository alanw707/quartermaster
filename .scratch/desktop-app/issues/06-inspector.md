# 06: The Inspector

**What to build:** For any session, the page lists every request it sent, and opens the **Inspector** on one: the request split into its parts (system prompt, tool definitions, each message and tool result) with each part's characters and its share of the request's tokens as an **Estimated Split**; which parts are new or changed since the request before; where the cached prefix ended; the usage reported for its response; and the raw bytes as sent, verified against their hash.

**Blocked by:** 03

**Status:** done

**Covers stories:** 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42

- [x] API: a session's requests, each with its number, turn, byte length, and whether it failed or was a retry.
- [x] API: one request inspected. The request is rebuilt and verified with the existing rebuild; when verification fails the response says so and carries no parts and no bytes.
- [x] Parts are read from the rebuilt body for each wire format the providers use (Anthropic messages, chat completions, responses), in order, each with category (system prompt, tool definitions, user message, model reply, tool result), characters, estimated tokens, content hash, and `new`, `changed` or `same` against the request before (by position and hash). The first request's parts are all `new`.
- [x] Estimated tokens share out the response's reported input total (input + cached-read + cache-write) in proportion to characters; with no reported usage, the local count is used and marked. Every figure is labelled estimated.
- [x] The cached prefix ends at the last leading part whose cumulative estimated tokens fit within the reported cached-read tokens. When the cached prefix is shorter than the request before's, that is flagged. When the provider did not report cached tokens, the response says not reported.
- [x] API: the raw bytes of a request, verified, as `qm request` prints them; refused when verification fails.
- [x] A function of the session record alone: the same answer for a session recorded by the CLI and by the app.
- [x] The page lists requests and shows the inspector: the parts table with sizes and change marks, the cache line, the reported usage, a part opened in full, and the raw bytes with the verification statement.
- [x] Tests through the serve API on records from real sessions against each fake provider wire: parts and categories; change marks across a tool-loop turn; the estimated split adds up to the reported total; the cached prefix from scripted cached-read tokens; a broken cache flagged; a tampered record refused.
- [x] One Playwright test opens the inspector on a request and sees its parts and the verified statement.

## Comments

Notes for later tickets (07 especially).

**Module.** `src/inspect.ts` holds the whole Inspector as pure functions of a session's events (`record.events` from `openRecord`); nothing in it reads files or writes the record, so a session recorded by the CLI or by the app gives the same answer. The endpoints are in `src/serve/inspector-api.ts` (`addInspectorRoutes`, registered in `apiRouter()`); the page views are in `ui/inspector.ts` (`requestsSection`, a section of the session view, and `showInspector`), reached through a small `Nav` object from `ui/main.ts`.

**Interface.**
- `listRequests(events): RequestSummary[]`, `RequestSummary` = `{ index, turn, byteLength: number|null, failed, retry }`. Turn = one after the last `turn_usage` before the request; `failed` = a `request_failed` for it or its answer ended `error`/`aborted`; `retry` = the request before it got a `request_retry`.
- `inspectRequest(events, index): Inspection | undefined` (undefined: no such request). `Inspection` = `RequestSummary &` either `{ verified: false, reason, expected?, actual? }` (no parts, no bytes) or `{ verified: true, hash, verification, wire, parts: SplitPart[], split: Split, response: ResponseUsage|null, cache: CachedPrefix }`.
  - `SplitPart` = `{ position, category, characters, hash, change: "new"|"changed"|"same", text, estimatedTokens, cached }`. `category` is `system_prompt | tool_definitions | user_message | model_reply | tool_result`. Order whatever the wire: system prompt (Anthropic `system`, responses `instructions`, or leading chat-completions system messages), tool definitions, then each input item. `characters` and `hash` are of the part's JSON with every `cache_control` left out (the marker moves; the content does not). `text` is the readable part (message text, tool output, else pretty JSON).
  - `Split` = `{ estimated: true, basis: "reported"|"counted_locally", total, label }`. Reported: the answer's `input + cacheRead + cacheWrite` shared out by characters with `shareOut` (whole tokens, sums exactly to `total`). No usage: each part `countTokensLocally(characters)`, total their sum.
  - `ResponseUsage` = `{ tokens: Tokens, stopReason?, errorMessage? }` from the first `assistant_message` after the request; null when none.
  - `CachedPrefix` = `{ reported: true, cachedReadTokens, parts, endsAfter: number|null, shorterThanBefore, partsBefore? }` or `{ reported: false, label }`. Not reported when the split is counted locally or the request's turn has `cacheReported: false` (that flag is per turn, so a turn with one such response marks all its requests).
- `rawRequest(events, index)` → `{ ok: true, bytes, statement }` | `{ ok: false, statement, expected?, actual? }` | undefined. Statements come from `verifiedStatement` / `failedStatement` in `src/requests.ts`, which `qm request` now uses too, so the wording is the same.
- Also exported: `bodyParts(body)` (category + value per part, no measuring), `wireOf(body)`, `shareOut(total, weights)`.

**For the Context Usage Report (07).** For the last successful request of each turn, `listRequests` gives turn and `failed`; `inspectRequest(...).parts` grouped by `category` summing `estimatedTokens` gives the per-category split, and `split.basis` says whether it is reported or counted locally. The largest parts: sort `parts` by `estimatedTokens`, with `position`, `category` and `text` for where each came from. Each `inspectRequest` call rebuilds the request and the one before it; for a long session that is quadratic-ish in blocks, fine so far, but cache if it shows.

**API.** `GET /api/sessions/:id/requests` → `{ requests: RequestSummary[] }`; `GET /api/sessions/:id/requests/:n` → `Inspection` (200 even when unverified, with `verified: false`); `GET /api/sessions/:id/requests/:n/raw` → the bytes as `application/octet-stream` with the statement in `x-qm-verification`, or 422 `{ error: "VERIFICATION FAILED ...", verified: false, expected?, actual? }`. An unknown request or a number that is not a whole number from 1 is 404.

**Tests.** `test/serve-inspector.test.ts` (Anthropic API: list, parts and change marks, split, cached prefix and broken cache, raw bytes, tampered record) and `test/serve-inspector-wires.test.ts` (chat completions and Anthropic messages through Copilot, responses through Codex; cache not reported). One Playwright test in `test/ui.test.ts`.
