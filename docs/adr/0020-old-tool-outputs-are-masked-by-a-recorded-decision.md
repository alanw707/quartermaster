# Old tool outputs are masked, by a decision recorded before the request

> **Status: proposed.** Not agreed yet. No code follows this ADR until the developer agrees, and the three open questions at the end are answered.

In a long session most of the context is old tool output: files read an hour ago, build logs, search results. The model rarely needs them again, yet every request resends them. Milestone seven keeps each result's full text in the Output Store, so the text sent can be shorter without anything being lost.

This ADR allows one thing that ADR-0013 forbids everywhere else: a request may carry, in place of an old tool result, a one-line reference to it. It is allowed only to the harness, only for tool results, and only by a decision written to the record before the request goes.

## Decisions

- **What is masked.** A `tool_result`'s text is replaced by one line:
  `[Output of <tool> <subject>, <chars> characters, not resent: <path>]`.
  The tool, the subject (the path read, the command run), the character count and the Output Store path all come from the record (`tool_call`, and the result's `details.shown`). The line is built by a pure function of those fields.
- **What is never masked.** User messages, the model's replies, tool calls and their arguments, the newest ten tool calls' results, a result with no stored output (a record from before the Output Store), and a result already shorter than 400 characters.
- **When.** When a request's estimated size passes a share of the context limit in effect (the threshold: see open question 1), every result older than the newest ten tool calls is masked at once. That is one batch. Masking does not run again until the size passes the threshold again.
- **The decision is recorded first.** Before the request goes, the session appends
  `context_masked { beforeRequest, toolCallIds, rule, reason }`.
  A mask stays in force for the rest of the session: later requests keep sending the reference.
- **The record itself is not rewritten** (ADR-0003). The `tool_result` event keeps what the model first saw, and the Output Store keeps the full text.
- **The rebuild check applies the masks.** A request's messages equal the recorded message events with the masks in force at that request applied. The check stays as strict as ADR-0013 made it: a request that differs from the record in any other way fails.
- **How it is done.** `convertToLlm` stays an identity. Masking uses Pi's `transformContext`, and that function reads only the recorded `context_masked` events. It decides nothing itself.
- **Settled per session.** `session_start` records the masking settings (threshold and how many calls are kept, or off). A continued session keeps what was recorded. A record with no masking settings reads as off.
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
- **Each batch costs one cache break**, from the first masked result on. The Inspector names a `context_masked` batch as the cause of that miss (ticket 08 names the changed message today).
- **A masked result costs a tool call to see again.** If the model re-reads often, masking loses. `qm replay` measures tokens saved and cache breaks on recorded sessions before the default is chosen (open question 2).
- **Estimates decide the trigger.** The size is characters divided by four, as elsewhere, so a batch can come a little early or late.
- **A model switch (ADR-0018)** changes the context limit; the threshold is judged against the limit in effect for the request.
- **New record fields:** the `context_masked` event; masking settings on `session_start`.
- **Deleting a session** already moves its Output Store with it (ADR-0019), so a reference never outlives its file inside one session. A session started from a handoff has its own store and no masks.

## Open questions for the developer

1. **The threshold.** The spec says 60% of the context limit, but handoffs come at 40% by default (`handoff.contextShare`), so at the defaults masking would never run. Proposed: the threshold is three quarters of the handoff share (30% of the window at the defaults), and 60% when handoffs are off.
2. **On or off for new sessions.** Proposed: build it switchable and off, measure it with `qm replay` on real recorded sessions, then turn it on by default only if it saves tokens after counting the cache breaks.
3. **How many calls are kept.** The spec says the newest ten. Proposed: keep ten, as a setting.
