# 15: Follow-ups from the real-service runs

**What to build:** Fix what ticket 13's real runs found. `qm models codex` and Codex sessions read the backend's own model listing instead of Pi's stale table. Copilot sessions pick each model's wire from the listing's `supported_endpoints`. The usage readout stops misreporting rejected and interrupted turns, and failure lines read correctly.

**Blocked by:** none (13's findings are in its `## Comments`)

**Status:** done

**Covers stories:** 42, 43, 44, 45 (as ticket 13 found them on real services)

- [x] `qm models codex` reads `GET <codex base>/codex/models?client_version=<v>` (with `v` at least 0.200.0; lower versions list only a hidden model), sending `Authorization: Bearer <access>`, `chatgpt-account-id` and `originator: pi`. Entries whose `visibility` is `hide` are left out. The context limit comes from each entry's `context_window`.
- [x] `qm run --provider codex` takes the model's context limit from the same listing (`session_start.contextLimit.source` says so). A model the listing does not have is still passed through, with Pi's usual limit, as now. The listing call stays out of the record.
- [x] A Copilot session picks the wire from the listing's `supported_endpoints`: `/v1/messages` gives the Anthropic-messages wire, `/chat/completions` the completions wire, `/responses` the responses wire; `ws:` entries are skipped. When an entry lists several, the order of preference is messages, completions, responses (messages carries cache markers and reports cache writes on Claude models; completions is the one known to work on real accounts). With no `supported_endpoints`, Pi's table decides, as now.
- [x] An interrupted or cut-off reply that streamed content but never got its usage chunk is counted locally, marked `counted locally`, and counts as a request of its turn. A failed request with no content still counts nothing.
- [x] A turn in which no request got a response prints `turn N cost: none (no response)` rather than a zero cost, records `cost: null`, and is neither priced nor unpriced in the session total, `qm sessions` or `qm cost`. A session with only such turns shows `no usage`. Older records whose such turns carry a zero cost read the same way (judged by `requests: 0`).
- [x] The rejection line does not end with `..` when the provider's message ends with a full stop.
- [x] A request that failed before any of it was sent (no `request` event in the turn) says the request was not sent; a failure after the request but before any reply text says it failed before the reply began. "Partway through the reply" is kept for a reply that had begun.
- [x] At the empty prompt, the first Ctrl+C prints the hint and the next one ends the session however long after it comes, unless a line was entered in between (the two-second window was shorter than a person reading the hint).

Out of scope, needs the user: prices for `gpt-4.1` on Copilot and the `gpt-6-*` Codex models (no published per-token figures found yet), Copilot Anthropic-messages and `/responses` wires on a paid account, the Anthropic section of ticket 13.

## Notes for the agent

- Ticket 13's `## Comments` hold the observed shapes. Make the fakes match them first (Codex listing below 0.200.0 returns only a hidden model; Copilot entries carry `supported_endpoints`), watch the tests go red, then fix.
- The Codex listing is fetched with the `fetch` from before any session wrapped it, as the login and refresh calls are.

## Comments
- **Codex listing, as probed on the real backend.** The reply is `{ models: [{ slug, display_name, visibility, context_window, max_context_window, priority, minimal_client_version, ... }] }`. The backend filters by `client_version` per model: 0.1.0 lists none, 0.99.0 one, 0.150.0 five, 0.199.0 and above all twelve. qm sends 0.200.0. `fake-codex.ts` filters the same way. Reading the listing when a session starts also renews an expired access token, so the mid-session renewal test now revokes between turns, and the not-sent test uses `fake.trustToken` for its forged token.
- **Copilot `supported_endpoints`.** Optional on each entry. `gpt-4.1` has none, and the order varies between entries, so qm applies its own preference rather than the listing's order. The fake refuses a wire a model does not list (`400 unsupported_api_for_model`), so a wrong choice fails a test.
- **Cut-off replies (`fillInUsage` in `src/cost.ts`).** With no usage at all, the whole local count is used. With Anthropic's partial usage (input and cache reported, output 0), the reported figures are kept and only the output is counted locally. A reported 0 output on a complete reply is trusted.
- **Ctrl+C at the prompt.** A time window was dropped for an armed flag, re-armed by an entered line, as Node's REPL does.
- Checked: `bun test` 145 pass, `bun run test:exe` 145 pass, `bun run typecheck` clean.
- **Review fixes (two-axis review against 735d862).** The Codex listing now goes through `request()`, so an unreachable backend becomes a `CodexError`; `connectCodex` then falls back to Pi's table instead of crashing session start. The "partway" line uses `sentence()`, so it can no longer print `..`. "Before the reply began" now means no reply text: thinking and tool-call blocks no longer count. When the listing picks a wire other than Pi's for a Copilot model, Pi's `reasoning` flag is kept. README's `qm models codex` row now names the listing.
- **Beyond the ticket, kept on purpose:** when the listing cannot be read, `qm run` warns and falls back to Pi's table; `qm models codex` fails when nothing is visible; its "max output" column is gone (the listing has no such figure); a refused token is renewed once and the listing is retried.
- **Tests for the review gaps.** The "before the reply began" line (Anthropic stream dropped after `message_start`), "not sent" on the step after a tool call (the tool lets the Codex token lapse and renewal is refused), and an older record with a zero cost on a `requests: 0` turn. The last one went red: `qm cost` still printed `$0.000000` for that turn, because the per-turn cell read the stored cost before asking whether the turn had a response. Fixed in `src/sessions.ts`. Checked: `bun test` and `bun run test:exe` 148 pass, typecheck clean.
