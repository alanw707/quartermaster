# 14: Codex sessions through ChatGPT sign-in

**What to build:** A developer logs in with their ChatGPT account and runs a session against an OpenAI Codex model, with everything the earlier tickets built: streamed replies, tools, permissions, a verified session record, retries and the usage readout. Cost is shown as notional dollars from OpenAI's per-token prices, labelled so it is never added to real cost. Copilot and the Anthropic API are unchanged; this is a third provider, `codex` (ADR-0007).

**Blocked by:** none (01 to 12 are done)

**Status:** ready-for-agent

**Covers stories:** 42, 43, 44, 45 (extended to a third provider)

- [ ] `qm login codex` opens the ChatGPT sign-in in the browser and stores the result. The local callback on port 1455 completes it; if the browser cannot reach the callback, pasting the redirect URL (or the code) at the prompt completes it instead. `qm logout codex` removes it.
- [ ] `qm models codex` lists the Codex models with their context limits (from Pi's table, since there is no listing to read).
- [ ] `qm run --provider codex --model <id>` completes a session with tool calls. The access token is renewed with the refresh token before a request when it is near expiry, and once on a 401, as Copilot's is.
- [ ] Every request goes over plain HTTP (`transport: "sse"`), never a WebSocket, so it is recorded, rebuilds from the session record and verifies against its hash. A test proves no WebSocket is opened.
- [ ] Pi's own retries stand in for qm's on this provider: each attempt is still its own `request` event, each failure a `request_failed`, and one failure is never retried by both layers (at most Pi's 4 attempts, not 16).
- [ ] No access token, refresh token or account id is in the record or the output. The `chatgpt-account-id` header is left out of the record like auth headers.
- [ ] Each turn's cost is printed as notional dollars from a `prices/codex.json` table (seeded from Pi's figures), labelled `notional`, never summed with real cost in the session line, `qm sessions` or `qm cost`.
- [ ] The prompt cache key (Pi's `sessionId`) is the qm session id, so turns of one session share the provider's cache.
- [ ] The fake provider speaks the Codex responses wire format over SSE, and the six core scenarios in `test/providers.test.ts` pass against it as a fourth set-up.
- [ ] Nothing above the provider gateway branches on which provider is in use.

## Notes for the agent

- Pi 0.73.1 has the pieces: `src/utils/oauth/openai-codex.js` (`loginOpenAICodex`, `refreshOpenAICodexToken`) and the `openai-codex-responses` provider (`providers/openai-codex-responses.js`), with ten models from `gpt-5.1` to `gpt-5.5`. Its login fixes the addresses (`auth.openai.com`, `chatgpt.com/backend-api`), so, as ticket 09 did for Copilot, write the flow in `src/codex.ts` with the same client id, scope and parameters, and overridable addresses (`QM_OPENAI_AUTH_BASE_URL`, `QM_CODEX_BASE_URL`) for the fake. Set `originator` to whatever Pi sends; check that it is accepted.
- Pi's Codex provider defaults to `transport: "auto"`, which tries a WebSocket first. Pass `transport: "sse"`. Its retry loop (`MAX_RETRIES = 3`, exponential from `BASE_DELAY_MS`) cannot be configured. For `codex`, give `retryRequests` a policy that records and explains failures but never retries.
- Read the stored credential before every request, as `copilotAccess()` does, and keep the login and refresh calls out of the record (use the `fetch` from before any session wrapped it).
- Notional cost: `Cost` and `turn_usage` need a `notional: true` marker, and `sessionTotal`, `addCosts` and the `qm sessions` grouping must keep notional amounts apart from real ones. GLOSSARY already defines notional cost.
- The Codex request body keeps history in `input`, so `RequestLog` records it inline, as for Copilot's responses-format models (ticket 10's note on record growth applies).
