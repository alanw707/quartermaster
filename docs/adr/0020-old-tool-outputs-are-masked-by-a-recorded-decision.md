# Old tool outputs are masked, by a decision recorded before the request

In a long session most of the context is old tool output: files read an hour ago, build logs, search results. The model rarely needs them again, yet every request resends them. Milestone seven keeps each result's full text in the Output Store, so the text sent can be shorter without anything being lost.

This ADR allows one thing that ADR-0013 forbids everywhere else: a request may carry, in place of an old tool result, a one-line reference to it. It is allowed only to the harness, only for tool results, and only by a decision written to the record before the request goes.

## Decisions

- **What is masked.** A `tool_result`'s text is replaced by one line:
  `[Output of <tool> <subject>, <chars> characters, not resent: <path>]`.
  The tool, the subject (the path read, the command run), the character count and the Output Store path all come from the record (`tool_call`, and the result's `details.shown`). The line is built by a pure function of those fields.
- **What is never masked by a history batch.** User messages, the model's replies, tool calls and their arguments, the newest ten tool calls' results, a result with no stored output (a record from before the Output Store), and a result already shorter than 400 characters.
- **Fresh duplicates.** Adaptive previews with masking enabled can reference an identical whole result already visible in context. This separate decision happens before the new result is first sent and leaves the earlier request prefix unchanged. Only successful read, grep, find and ls calls with matching arguments and stored hashes qualify. The original must remain visible when the reference is created. The minimum is 1,000 characters, or 512 with evidence when the reference saves at least 128 characters. Record this as `rule: "repeat"` independently of the history batch threshold and recent-result protection.
- **When.** When a request's estimated size passes a share of the context limit in effect (the threshold), every maskable result older than the newest ten is masked at once. That is one batch. A batch runs only if it saves at least 5% of the context limit; otherwise a session that stays above the threshold would mask one result on every request.
- **The threshold is a setting.** `masking.contextShare` is a share of the context limit. Left at `null`, it is three quarters of `handoff.contextShare` (30% of the window at the defaults), or 60% with handoffs off. The spec's fixed 60% would never be reached, because handoffs come at 40% by default.
- **How many results are kept is a setting.** `masking.keep`, ten by default.
- **Policy defaults.** Maximum enables masking unless explicitly configured. Balanced defaults to off. Full disables masking. A warm prefix can defer a batch until context pressure increases.
- **The decision is recorded first.** Before the request goes, the session appends
  `context_masked { toolCallIds, rule, reason, tokens, savedTokens }`.
  Its place in the record says which request it came before. A mask stays in force for the rest of the session: later requests keep sending the reference.
- **The record itself is not rewritten** (ADR-0003). The `tool_result` event keeps what the model first saw, and the Output Store keeps the full text.
- **The rebuild check applies the masks.** A request's messages equal the recorded message events with the masks in force at that request applied. The check stays as strict as ADR-0013 made it: a request that differs from the record in any other way fails.
- **How it is done.** `convertToLlm` stays an identity. Masking uses Pi's `transformContext`, and that function reads only the recorded `context_masked` events. It decides nothing itself.
- **Settled per session.** `session_start` records the masking in effect (`masking: { contextShare, keep }`, absent when off). A continued session keeps what was recorded. A record with no masking settings reads as off.
- **The model can get the text back.** The reference names the stored file, which the model can read with `read` and a line range, or search with `grep`.
- **Extensions still cannot do this.** ADR-0013 stands for extensions: no hook on the message list is offered.

## Why batches

A provider's prompt cache matches a request from its start. Masking one old result changes the prefix at that result, so everything after it is read at full price once. A rolling rule (mask whatever is now older than ten calls, on every request) would do that on every request and cost more than it saves. One batch breaks the cache once, and the requests after it reuse the new, shorter prefix.

## How it sits with handoffs (ADR-0002)

Masking is not compaction. Nothing is summarised, no model writes anything, and each masked result is still readable in full. A handoff still ends the session at its trigger. Masking only makes a session reach that trigger later, with more of the context spent on the conversation and less on old output.

## Considered options

- **A rolling window on every request.** Rejected: it breaks the cache on every request.
- **A summary written by a model.** Rejected: it costs a request, it cannot be rebuilt from the record, and it can be wrong. This is the compaction ADR-0002 turned down.
- **Dropping the old results.** Rejected: a tool call with no result is not valid on any wire, and the model would no longer know the call ran.
- **Masking in `transformContext` with nothing recorded.** Rejected: the request would still verify by its hash, but the record would not explain it (the case ADR-0013 was written to stop).
- **Rewriting the old `tool_result` events.** Rejected: the record is append-only, and it would hide what the model saw at the time.
- **Leaving it to the model** (a tool the model calls to forget an output). Rejected for now: it costs tool definition tokens in every session and depends on the model noticing. Replay can measure it later.

## Consequences

- **ADR-0013 is amended.** "Nothing earlier is ever rewritten or removed" gains one exception, named here. The rebuild check's rule becomes: the recorded messages, with recorded masks applied.
- **Each batch costs one cache break**, from the first masked result on. The Inspector names the masking batch as the cause of that miss.
- **A masked result costs a tool call to see again.** If the model re-reads often, masking loses. `qm replay --mask <share> [--keep <n>]` gives the tokens saved and the batches (one cache break each) on a recorded session. It cannot see re-reads masking would have caused.
- **Estimates decide the trigger.** The size is characters divided by four, as elsewhere, so a batch can come a little early or late.
- **A model switch (ADR-0018)** changes the context limit; the threshold is judged against the limit in effect for the request.
- **New record fields:** the `context_masked` event; masking settings on `session_start`.
- **Deleting a session** already moves its Output Store with it (ADR-0019), so a reference never outlives its file inside one session. A session started from a handoff has its own store and no masks.

## Agreed with the developer (2026-12-11)

1. **The threshold** is configurable (`masking.contextShare`), and by default follows the handoff share rather than the spec's fixed 60%. To mask later, raise it together with `handoff.contextShare`: masking at or past the handoff share never runs.
2. **Off for new sessions** until replay on real sessions shows it pays.
3. **Ten results kept**, as a setting.
