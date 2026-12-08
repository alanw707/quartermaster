# 13: Manual check against the real services

**What to build:** A person runs a short scripted session against the real Copilot service and the real Anthropic API to close the milestone. It is not automated because it spends real credits. It answers the open facts the spec lists.

**Blocked by:** 05, 06, 08, 10, 11, 12

**Status:** ready-for-human

**Covers stories:** none directly; it confirms the milestone as a whole

- [x] A written checklist exists for the run: log in, list models, a session with a read, an edit and a command, an interruption, then reprint and verify a request. See [manual-check.md](../manual-check.md).
- [ ] The checklist passes against Copilot and against the Anthropic API, using the compiled executable.
- [ ] The checklist's Codex section passes, once ticket 14 is done.
- [x] Recorded answer: does Copilot's response include token usage, and cached-token counts? If not, the Copilot readout is confirmed as marked "counted locally". (Yes, both, on chat completions; see Comments.)
- [ ] The cost `qm` reports for the run is compared with what each provider's own usage page shows, and the difference is written down.
- [ ] A second turn on each provider shows cached-read tokens above zero.
- [ ] Findings are appended under a `## Comments` heading in this file, and the spec's "Further Notes" is updated with the settled facts.

## Comments

**2026-12-08, Copilot part run by Claude** (individual plan, `api.individual.githubcopilot.com`), with `dist/qm.exe` built from 5b17368 plus the listing fix below, scripted stdin, sessions `20261208-132106-e115a2`, `20261208-132140-1079ea`, `20261208-132157-98986f`. The real-console Ctrl+C steps (S.5, S.6, S.8) were not run: they need a person at a terminal.

- **Login.** The device-code flow, the token exchange and the stored credential worked first time against real GitHub.
- **Model listing: bug found and fixed.** The real listing (49 entries) marks **every** entry `model_picker_enabled: false`, so the filter in `listCopilotModels` dropped them all and `qm models` and `qm run` said "Copilot lists no chat models". The filter now keeps every `type: "chat"` entry, and `qm models` gains a `policy` column (`policy.state`). The fake now defaults to `pickerEnabled: false` and takes `policy`; new test in `test/copilot.test.ts`. 107 tests pass.
- **Policies are real** (ticket 10, question 5): many models are `policy: disabled` (every Claude 5.x, `gpt-6-sol`, `gemini-*`, …). qm does not enable them (Pi does, at login); enabling stays a deliberate act in the account's Copilot settings.
- **Model ids differ from Pi's table and our price table.** `claude-sonnet-4.6` and `gpt-5.3-codex` are not offered to this account at all. The listing's `supported_endpoints` says which wire each model takes (`/v1/messages`, `/chat/completions`, `/responses`, `ws:/responses`); qm ignores it and picks the wire from Pi's table, which knows none of the current models.
- **"Enabled" does not mean usable.** `claude-haiku-4.5` (policy enabled, `/v1/messages` and `/chat/completions`) and `gpt-6-luna` (`/responses`) are refused on every path with `400 model_not_supported`. Newer `Editor-Version` headers make no difference. `gpt-4.1` works. Cause not found; it may be the plan or client gating. Needs the account owner to look.
- **Usage: settled.** Copilot's chat completions report token usage and `prompt_tokens_details.cached_tokens`. Nothing is counted locally on `gpt-4.1`.
- **Caching: works.** With an ~7,500-token prefix, turns 2 and 3 read 7,424 tokens from cache (78 and 131 fresh input tokens). The no-cache notice correctly fired on an earlier session whose prefix (~300 to 1,200 tokens) was under OpenAI's 1,024-token minimum.
- **Tools on the real service.** Edit and shell asked permission, took `y`, and acted (`hello.txt` changed; `Get-ChildItem` ran).
- **Requests verify.** All 18 requests of the three sessions rebuild from the record and match their hashes (up to 33,931 bytes).
- **Cost: open.** `gpt-4.1` has no row in `prices/copilot.json`, so cost is `price unknown`. GitHub's price for it under token billing still has to be looked up. The usage-page comparison is not done.
- **Small output faults seen.** A turn whose request is rejected still prints `0.000000 (copilot, credits)` as its cost and is counted in `qm sessions` totals as a priced session; it should say no usage. The rejection line ends with `..` when the provider's message ends with a full stop.

Still to do for this ticket: the Ctrl+C steps by hand; Anthropic (section B); Codex (section C, after ticket 14); the usage-page comparison; a Claude model and a `/responses` model on Copilot once one is usable on the account.
