# 05: When drafting fails: interrupts and the rule-built fallback

**What to build:** A drafting turn that fails no longer leaves the developer stuck. When the drafting request fails at the provider's context limit, the core builds the Handoff from the record by fixed rules, in the same sections and marked rule-built. For any other failure, after the usual retries, the client offers "retry drafting" or "build by fixed rules". An interrupt during drafting cancels the Handoff and leaves the session open.

**Blocked by:** 02

**Status:** done

**Covers stories:** 13, 14, 15

- [x] The rule-built Handoff is a pure function of the session's events. It fills Goal with the first user message, Files involved with the files written or edited, and Done so far with the last model reply, and leaves Decisions made, Next steps and Open questions empty for the developer to fill.
- [x] Context-limit failures are recognised for each provider's wire (the fakes' overflow error shapes, matched to what the real services send where known), and lead straight to the fallback.
- [x] The `handoff` event records `drafted: "rules"`. The CLI, and later the app, label it rule-built wherever it is shown.
- [x] Any other failure, after the existing retries, asks the client: `[r]etry drafting · [b]uild by fixed rules` in `qm run`.
- [x] Ctrl+C during drafting ends the drafting turn as interrupted, records no `handoff`, and leaves the session open for the next message.
- [x] Tests through `qm run`: the fake returns a context-overflow error and the fallback's text and record follow; another error and both choices; an interrupt during drafting.

## Comments

**2026-12-08, done.** Tests: `test/handoff-failures.test.ts`, through `qm run` on Anthropic messages (`anthropic`), chat completions (`copilot gpt-4.1`) and Codex responses (`codex gpt-5.4`), plus unit tests of `ruleBuiltHandoff`. Interrupt, retries before the choice, a reply with no text, and input ending at the choice run on `anthropic` only.

### For ticket 07: the failure result and how a client chooses

All in `src/handoff.ts`.

- `requestHandoff(session): Promise<HandoffRequest>`:
  ```ts
  type HandoffRequest =
    | { ok: true; handoff: Handoff }
    | { ok: false; reason: "failed"; error: string }
    | { ok: false; reason: "interrupted" | "no_text" };
  ```
  - **Context limit:** no question. The core builds the Handoff by fixed rules itself and returns `ok: true` with `handoff.drafted === "rules"`. That is the only way `requestHandoff` returns a rule-built Handoff, so a client can say "the drafting request failed at the context limit" from that alone.
  - **`failed`:** any other failure, after the gateway's usual retries. `error` is the provider's reason, from the last `request_failed` event of the drafting turn, otherwise the reply's `errorMessage`. The runner has already sent its usual `failure` event with the full explanation. The session is still open and nothing more was recorded.
  - **`no_text`:** the drafting reply had no text. `qm run` offers the same choice as for `failed`.
  - **`interrupted`:** Ctrl+C. Offer nothing; the session carries on.
- The client's choice after `failed` / `no_text`:
  - **Retry drafting:** call `requestHandoff(session)` again. It runs another drafting turn, marked like the first. The failed turn stays in the record and in the conversation, as for any failed turn, so the retry's request holds the instruction twice. All three wires accept that.
  - **Build by fixed rules:** call `buildHandoffByRules(session): Handoff`. It appends `handoff` `{ text, drafted: "rules", instructionVersion }`, then `session_end` `"handoff"`.
  - **Neither** (the developer walks away): call nothing; the session stays open.
- `qm run` (`src/cli.ts`): `[r]etry drafting · [b]uild by fixed rules`. When input ends, there is no Handoff. A rule-built Handoff prints between `--- Handoff (rule-built) ---` and `---`. The app should label it the same way wherever it shows one (`handoff.drafted === "rules"`, also in `handoffOf` / `readHandoff`).
- `ruleBuiltHandoff(events): string` is pure, and the app can preview it before the developer picks rules.
  - Goal is the first message the developer wrote. In a session started from a Handoff, it is that Handoff's own Goal section.
  - Done so far is the last whole reply: replies cut off by an error or Ctrl+C are skipped.
  - Files involved lists each file a successful `write`/`edit` changed, once each. Nothing a drafting turn did counts.
  - Decisions made, Next steps and Open questions are headings only.
  - `instructionVersion` is recorded as `HANDOFF_INSTRUCTION_VERSION`, because the sections are the instruction's.

### For ticket 10: the overflow shapes matched, and on what evidence

None of these has been seen from a real service in this project yet. The fakes send them through `contextOverflow()` in `test/fake-provider.ts`, which `fake-copilot.ts` and `fake-codex.ts` also serve.

- **Anthropic messages:** 400 `{"type":"error","error":{"type":"invalid_request_error","message":"prompt is too long: N tokens > M maximum"}}`. Evidence: Pi's `utils/overflow.js` notes, and the shape qm's `retry.ts` already matched.
- **Copilot (chat completions, `/responses`):** 400 `{"error":{"message":"prompt token count of N exceeds the limit of M","code":"model_max_prompt_tokens_exceeded"}}`. Evidence: the message is from Pi's overflow notes. The code is from public reports, so it is less certain.
- **Codex:** HTTP 200, then a `response.failed` SSE event with `response.error = { code: "context_length_exceeded", message: "Your input exceeds the context window of this model. Please adjust your input and try again." }`. Evidence: Codex CLI handles this code on `response.failed`, and Pi's Codex provider turns the event into the reply's `errorMessage`. Because the HTTP status is 200, no `request_failed` is written.
- **Detection** (`draftingFailure`, internal to `src/handoff.ts`) reads the drafting turn's events, by either of two routes:
  - `request_failed.contextTooLong`, from `CONTEXT_TOO_LONG` in `src/retry.ts`. That regex now also reads `error.code` and knows Copilot's message and code; this changes the advice on ordinary turns too.
  - Pi's `isContextOverflow` on the turn's last reply. This is the only route for Codex.

  When ticket 10 records the real bodies, correct the fakes and these two patterns together.

### Left as is
- `chooseAfterFailure` and `chooseStart` (`src/cli.ts`) repeat one small prompt loop. I did not merge them because ticket 04 is editing `chooseStart` at the same time.
