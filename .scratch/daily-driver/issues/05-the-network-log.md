# 05: The network log

**What to build:** Every call to a provider other than a model request goes through one wrapper around `fetch`. That covers logins, token refreshes, Copilot's token exchange and model listings. The wrapper appends a line to `~/.quartermaster/network.jsonl`:
- time and method;
- the URL, with secret query values masked;
- status, duration and response size;
- which feature made the call.

Headers and bodies are never written. Model requests stay in session records and are not duplicated.

**Blocked by:** None (can start immediately)

**Status:** todo

**Covers stories:** 25, 26 (core and `qm serve`)

- [ ] Every `fetch` in `src/` outside the model-request path goes through the wrapper. A test fails if a new direct `fetch` appears (a grep over `src/`).
- [ ] Query values for keys like `code`, `token`, `key`, `secret`, `state` and `code_verifier` are replaced with `***`. Nothing from an `Authorization` header or a body is ever written.
- [ ] A failed call (network error, timeout) is logged with its error instead of a status.
- [ ] `GET /api/network?limit=&before=` returns entries newest first, for the app (ticket 12).
- [ ] Tests:
  - a Copilot login, a Codex login and a model listing against the fake servers;
  - the log has each call;
  - a scan of the log finds none of the fakes' tokens, keys or codes.
