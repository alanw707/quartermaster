# 13: Manual check against the real services

**What to build:** A person runs a short scripted session against the real Copilot service and the real Anthropic API to close the milestone. It is not automated because it spends real credits. It answers the open facts the spec lists.

**Blocked by:** 05, 06, 08, 10, 11, 12

**Status:** done (Anthropic run and billing comparisons deferred, see Comments)

**Covers stories:** none directly; it confirms the milestone as a whole

- [x] A written checklist exists for the run: log in, list models, a session with a read, an edit and a command, an interruption, then reprint and verify a request. See [manual-check.md](../manual-check.md).
- [ ] The checklist passes against Copilot and against the Anthropic API, using the compiled executable.
- [x] The checklist's Codex section passes, once ticket 14 is done. (On `gpt-6-luna`; Ctrl+C not repeated on Codex.)
- [x] Recorded answer: does Copilot's response include token usage, and cached-token counts? If not, the Copilot readout is confirmed as marked "counted locally". (Yes, both, on chat completions; see Comments.)
- [ ] The cost `qm` reports for the run is compared with what each provider's own usage page shows, and the difference is written down.
- [ ] A second turn on each provider shows cached-read tokens above zero. (Copilot and Codex: yes. Anthropic: not run.)
- [ ] Findings are appended under a `## Comments` heading in this file, and the spec's "Further Notes" is updated with the settled facts.

## Comments

**2026-12-08, Copilot part run by Claude** (individual plan, `api.individual.githubcopilot.com`), with `dist/qm.exe` built from 5b17368 plus the listing fix below, scripted stdin, sessions `20261208-132106-e115a2`, `20261208-132140-1079ea`, `20261208-132157-98986f`. The real-console Ctrl+C steps (S.5, S.6, S.8) were not run: they need a person at a terminal.

- **Login.** The device-code flow, the token exchange and the stored credential worked first time against real GitHub.
- **Model listing: bug found and fixed.** The real listing (49 entries) marks **every** entry `model_picker_enabled: false`, so the filter in `listCopilotModels` dropped them all and `qm models` and `qm run` said "Copilot lists no chat models". The filter now keeps every `type: "chat"` entry, and `qm models` gains a `policy` column (`policy.state`). The fake now defaults to `pickerEnabled: false` and takes `policy`; new test in `test/copilot.test.ts`. 107 tests pass.
- **Policies are real** (ticket 10, question 5): many models are `policy: disabled` (every Claude 5.x, `gpt-6-sol`, `gemini-*`, …). qm does not enable them (Pi does, at login); enabling stays a deliberate act in the account's Copilot settings.
- **Model ids differ from Pi's table and our price table.** `claude-sonnet-4.6` and `gpt-5.3-codex` are not offered to this account at all. The listing's `supported_endpoints` says which wire each model takes (`/v1/messages`, `/chat/completions`, `/responses`, `ws:/responses`); qm ignores it and picks the wire from Pi's table, which knows none of the current models.
- **"Enabled" does not mean usable.** `claude-haiku-4.5` (policy enabled, `/v1/messages` and `/chat/completions`) and `gpt-6-luna` (`/responses`) are refused on every path with `400 model_not_supported`. Newer `Editor-Version` headers make no difference. `gpt-4.1` works. Cause found: the account is Copilot Free (`sku: free_limited_copilot` in the token exchange). `GET api.github.com/copilot_internal/user` shows `quota_snapshots.premium_interactions.entitlement: 0`, so every premium model is refused, whatever its policy says. GitHub's plans page says Free has "Auto model selection only", which is likely why every entry is `model_picker_enabled: false` on this account; a paid account probably marks its models true. The listing fix stands either way. Chat (200) and completions (2,000) quotas have `token_based_billing: true` and still show `credits_used: 0` after these sessions, so `gpt-4.1` costs nothing on this plan. That endpoint could later show remaining quota beside the cost readout.
- **Usage: settled.** Copilot's chat completions report token usage and `prompt_tokens_details.cached_tokens`. Nothing is counted locally on `gpt-4.1`.
- **Caching: works.** With an ~7,500-token prefix, turns 2 and 3 read 7,424 tokens from cache (78 and 131 fresh input tokens). The no-cache notice correctly fired on an earlier session whose prefix (~300 to 1,200 tokens) was under OpenAI's 1,024-token minimum.
- **Tools on the real service.** Edit and shell asked permission, took `y`, and acted (`hello.txt` changed; `Get-ChildItem` ran).
- **Requests verify.** All 18 requests of the three sessions rebuild from the record and match their hashes (up to 33,931 bytes).
- **Cost: open.** `gpt-4.1` has no row in `prices/copilot.json`, so cost is `price unknown`. GitHub's price for it under token billing still has to be looked up. The usage-page comparison is not done.
- **Small output faults seen.** A turn whose request is rejected still prints `0.000000 (copilot, credits)` as its cost and is counted in `qm sessions` totals as a priced session; it should say no usage. The rejection line ends with `..` when the provider's message ends with a full stop.

**2026-12-08, Ctrl+C by hand in a real console** (Claude Code's Terminal panel, interactive stdin, `dist/qm.exe`, Copilot `gpt-4.1`, session `20261208-133107-2e7ff9`). All passed:

- During a streaming reply: the stream stopped, `qm: the turn was interrupted.`, session open. Record: `interrupt {turn 3, during "reply"}`, `assistant_message` with `stopReason: "aborted"`.
- During a shell command (`ping -n 30`, allowed with `y`): the turn stopped; no `PING.EXE` left afterwards. Record: `interrupt {during "tool"}`, `tool_result` `isError: true`, "The command was interrupted and its processes were stopped."
- The next turn worked normally, and the console read survived both interrupts.
- Two presses at the empty prompt ended the session (`session_end` reason `interrupt`). The hint line was printed twice before it ended. Either the first two presses were more than two seconds apart, or the second press re-printed the hint; worth a look.
- All 5 requests of the session verify, including the one after the interrupted tool call.
- **Finding:** an interrupted reply records **0 tokens** for its turn (`turn 3 tokens: 0 input, 0 output`), because the stream was cut before the usage chunk arrived. The provider still read the prompt and produced ~80 words, so qm under-reports that turn. It could count the partial turn locally and mark it so.

Still to do for this ticket: Anthropic (section B); Codex (section C, after ticket 14); the usage-page comparison; a Claude model and a `/responses` model on Copilot once one is usable on the account.

**2026-12-08, Codex part run by Claude** (ChatGPT account, plan `prolite` per the token's claims), `dist/qm.exe` from f47a988 plus the Pi `atob` patch, sessions `20261208-134334-c6867c` (`gpt-5.4`, refused), `20261208-134414-acdbbd` and `20261208-134420-840823` (`gpt-6-luna`). Ctrl+C was not repeated on Codex.

- **Login works.** Browser sign-in, the callback on `localhost:1455`, the client id with `originator=pi`, and the token exchange all worked first time. The note about ADR-0007 is printed after login.
- **Pi's model table is stale for real accounts.** All ten models it lists (`gpt-5.1` to `gpt-5.5`, the `-codex` variants, `gpt-5.3-codex-spark`) are refused with `400: The '<model>' model is not supported when using Codex with a ChatGPT account.` The backend has a listing, `GET /backend-api/codex/models?client_version=<v>`: below about 0.2 it returns only a hidden `codex-auto-review`; from 0.200.0 up it lists `gpt-6.2-sol`, `gpt-6.2-astra`, `gpt-6.1-terra`, `gpt-6.1-sol`, `gpt-6-astra`, `gpt-6-sol`, `gpt-6-luna`, `gpt-5.6-luna` (plus hidden ones). Each entry carries `context_window` (272,000 for `gpt-6-luna`), `max_context_window`, `visibility`, `available_in_plans`, `prefer_websockets` and more. **`qm models codex` should read this listing**, as `qm models` reads Copilot's, and take limits from it.
- **The full session script passes on `gpt-6-luna`** (unknown to Pi, passed through): read, a second turn, edit and shell with permission, a final turn. `hello.txt` changed.
- **Usage and caching: settled for Codex.** Real token counts and cached tokens are reported. Turn 2 read 7,296 tokens from cache; later turns 7,424 to 14,720.
- **Requests verify.** All 8 requests rebuild and match their hashes. Every request went to `POST https://chatgpt.com/backend-api/codex/responses` over plain HTTP (so through the recording wrapper), `store: false`, `prompt_cache_key` equal to the qm session id.
- **No secrets in the record.** Neither token nor the account id appears anywhere in it; recorded header names are `accept, content-type, openai-beta, originator, user-agent, x-client-request-id`.
- **The `atob` patch: needed in general, not for this token.** This account's real payload has no `-` or `_`, so Pi's plain `atob` would have worked here. Whether a payload contains them depends on its bytes, so some accounts' tokens will fail without the patch. The patch stays.
- **Cost: price unknown, context limit unknown** for every model the account can use, because `prices/codex.json` and Pi's table hold only the refused models. Reading the listing fixes the limit; the notional price for `gpt-6-*` still needs OpenAI's API prices.
- **Same output faults as on Copilot:** a rejected turn prints `$0.000000 (codex, USD, notional)` rather than "no usage", and the rejection line ends with `..`.

**2026-12-08, closed with two items deferred** (the user's decision). The milestone closes on the Copilot and Codex runs. Two items are not done and are carried forward, not dropped:

- **Section B, the Anthropic API run** (B.1 to B.4): a session through S.1 to S.8 on `claude-sonnet-4-6`, its requests verified, and a second turn's cached-read tokens checked. The Anthropic wire stays covered by the fake-provider tests only. It is the one billing style with separate cache-write pricing not yet checked against a real invoice.
- **The billing comparisons** (A.7 and B.4): `qm`'s totals set against GitHub's and Anthropic's own usage pages. On the Copilot Free account the comparison is moot (`credits_used: 0`), so it needs a paid account or an API key.

The unticked boxes above are those two items. Run them whenever a key or a paid account is at hand; `manual-check.md` still holds the steps.
