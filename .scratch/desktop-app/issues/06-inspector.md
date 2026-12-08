# 06: The Inspector

**What to build:** For any session, the page lists every request it sent, and opens the **Inspector** on one: the request split into its parts (system prompt, tool definitions, each message and tool result) with each part's characters and its share of the request's tokens as an **Estimated Split**; which parts are new or changed since the request before; where the cached prefix ended; the usage reported for its response; and the raw bytes as sent, verified against their hash.

**Blocked by:** 03

**Status:** ready-for-agent

**Covers stories:** 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42

- [ ] API: a session's requests, each with its number, turn, byte length, and whether it failed or was a retry.
- [ ] API: one request inspected. The request is rebuilt and verified with the existing rebuild; when verification fails the response says so and carries no parts and no bytes.
- [ ] Parts are read from the rebuilt body for each wire format the providers use (Anthropic messages, chat completions, responses), in order, each with category (system prompt, tool definitions, user message, model reply, tool result), characters, estimated tokens, content hash, and `new`, `changed` or `same` against the request before (by position and hash). The first request's parts are all `new`.
- [ ] Estimated tokens share out the response's reported input total (input + cached-read + cache-write) in proportion to characters; with no reported usage, the local count is used and marked. Every figure is labelled estimated.
- [ ] The cached prefix ends at the last leading part whose cumulative estimated tokens fit within the reported cached-read tokens. When the cached prefix is shorter than the request before's, that is flagged. When the provider did not report cached tokens, the response says not reported.
- [ ] API: the raw bytes of a request, verified, as `qm request` prints them; refused when verification fails.
- [ ] A function of the session record alone: the same answer for a session recorded by the CLI and by the app.
- [ ] The page lists requests and shows the inspector: the parts table with sizes and change marks, the cache line, the reported usage, a part opened in full, and the raw bytes with the verification statement.
- [ ] Tests through the serve API on records from real sessions against each fake provider wire: parts and categories; change marks across a tool-loop turn; the estimated split adds up to the reported total; the cached prefix from scripted cached-read tokens; a broken cache flagged; a tampered record refused.
- [ ] One Playwright test opens the inspector on a request and sees its parts and the verified statement.
