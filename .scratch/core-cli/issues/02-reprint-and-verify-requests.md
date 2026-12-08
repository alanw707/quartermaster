# 02: Reprint and verify any past request

**What to build:** A developer can print any request a past session sent, exactly as it went over the wire, rebuilt from the session record alone. The rebuild is checked against a hash of the bytes actually sent, and a mismatch is reported loudly. Credentials never appear in the record (ADR-0003).

**Blocked by:** 01

**Status:** done

**Covers stories:** 24, 26, 27, 28, 29, 41

- [x] The session record captures every event that shapes a request: system prompt, tool definitions, messages, tool results, model and settings.
- [x] Message blocks are stored once and referenced, so the record does not repeat earlier messages with every request.
- [x] Each request event carries a hash of the bytes actually sent.
- [x] A command prints a chosen request of a chosen session, rebuilt from the record, and states that it was verified against the hash.
- [x] When the rebuild does not match the hash, the command says so clearly, exits with a failure code, and does not present the output as trustworthy.
- [x] A test compares the bytes the fake provider received with the rebuilt request and finds them identical, across a session of several turns.
- [x] A test searches the session record for the API key and the auth header value and finds neither.

## Comments

**2026-12-08, done.** New command: `qm request <session> <number>`. The session is an id, or a prefix that fits one session; requests count from 1. The rebuilt body goes to stdout byte for byte (no added newline unless stdout is a terminal); the line starting `Verified:` goes to stderr. On a mismatch it prints `qm: VERIFICATION FAILED ...` to stderr, prints nothing to stdout and exits with code 2. A bad session or number exits with code 1.

How the bytes are captured: `src/requests.ts` wraps the global `fetch`, and `watchRequests` in `src/gateway.ts` scopes it to the model's base URL. Pi's Anthropic provider builds its SDK client on the global `fetch`, so the wrapper sees the body string the SDK sends; the test confirms it against the bytes the fake provider received. Pi's `onPayload` option was not used, because it hands over the parameters object before the SDK serialises it, not the bytes.

Two new event types in the session record, both written before the request is sent:

- `block`: `{ id, value }`. One piece of a request body, stored once: a message, the `system` value, or the `tools` value, in wire format. `id` is the first 16 hex characters of the SHA-256 of the value's JSON.
- `request`: `{ index, method, url, headers, hash, byteLength, encoding, body }`. `index` counts from 1. `hash` is `sha256:<hex>` of the body bytes sent. With `encoding: "refs"`, `body` is the JSON body in its original key order with `system`, `tools` and each entry of `messages` replaced by `{ "$block": id }`; model and settings (`max_tokens`, `stream`, `thinking` and so on) stay inline. A message reference may also carry `cache_control` and `textAsPart`, because Pi moves the cache marker to the newest message on every request. With `encoding: "raw"`, `body` is the body text; this is the fallback when the refs form would not reproduce the bytes, which is checked at write time.

Notes for later tickets:

- Tests that list every event type of a record now see `block` and `request` events between a `user_message` and its `assistant_message`. Filter them out, as `test/session.test.ts` now does.
- The first criterion is ticked on the strength of the mechanism: `tools` and every message, tool results included, are captured at the wire. This ticket has no tools, so no test covers them yet. The tools ticket should add a reprint check to a tool-call session.
- A retry is a new `fetch` call, so it will get its own `request` event and number.
- Header names matching `auth|key|token|secret|cookie|session|credential|signature` are left out of the record, as is any header whose value contains the stored API key. A new credential kind (Copilot) must be added to the secrets passed in `watchRequests`.
- Only `system`, `tools` and `messages` are stored as blocks, which fits the Anthropic wire format. A body of another shape is still recorded and verified.
- The Pi-level `user_message` and `assistant_message` events are unchanged, so message text is in the record twice, once in Pi's form and once in wire form. Both grow linearly with the session.
- Only the request body is hashed and rebuilt. Headers are recorded for reading and are not part of the verification.
- The worktree for this ticket was created at the commit before ticket 01, so the branch was fast-forwarded to `main` (f6124e4) before work began.
