# History summaries are an experiment, recorded before the request

Milestone 7B compares four ways of keeping a long task's requests small: full history, result references (masking,
ADR-0020), Handoffs (ADR-0002), and a summary of the older messages. The first three exist. The fourth needs a
request to carry something the record's messages do not hold, which ADR-0013 forbids and ADR-0020 allowed only for
masks. This ADR allows it for one more thing, behind a setting that is off, so that the comparison can be run. It
changes no default: ADR-0002 stands, and Handoffs remain the way a session stays small.

## Decisions

- **What is sent.** Past a share of the context limit, the conversation's first messages, all but the newest `keep`,
  go as one user message carrying a summary of them. The newest summary covers the conversation from its first
  message, so a later summary replaces an earlier one whole.
- **Who writes it: Quartermaster, from the messages, not a model.** The user's messages (each up to 2,000
  characters), each reply's text (up to 300), and each tool call as one line: the tool, what it was about, the size
  of its output and the Output Store path where it can be read again. It costs no request and is a pure function of
  the record, so `qm replay` reaches the same text.
- **Never part a call from its result.** The summary always ends just before a reply that did not fail, so every
  result of every call it covers is covered too, and the summary (a user message) is followed by a reply on every wire.
- **Recorded first.** Before the request goes, the session appends
  `history_summarised { range: { messages, fromSeq, toSeq }, text, rule, reason, tokens, savedTokens }`.
  `range.messages` counts the conversation's messages from the first (the record's `user_message`,
  `assistant_message` and `tool_result` events, one per message); the seqs say which events those are.
- **The rebuild check applies it.** A request's messages equal the recorded message events, masks in force applied,
  with the range of the newest summary before the request replaced by one user message carrying its recorded text.
  Any other difference still fails (ADR-0013). Without the event the record would not explain the request.
- **Batches, as masks.** A summary runs only when it saves at least 5% of the context limit: each breaks the cache
  from the first message, and the Inspector names it as the cause of that miss.
- **Settings.** `history: { summarise, contextShare, keep }`; `summarise` false by default, `contextShare` null for
  masking's rule (three quarters of `handoff.contextShare`, 0.6 with handoffs off), `keep` 20 messages. Settled per
  session: `session_start` records `summarise: { contextShare, keep }` when on; a continued session keeps it and the
  summary in force.

## Why not a model-written summary

It would cost a request in every batch, a second request type in the record with its own cost, and it can be wrong
in ways no check catches. The spec leaves model-written summaries as a default out of scope, and the experiment
first has to show that any summary pays. If a written-by-rules summary loses to masking or Handoffs, a model-written
one has to win by more than its own cost; that would be its own experiment, recorded the same way.

## Consequences

- **ADR-0013 gains a second named exception** beside masks: the recorded summary.
- **New record fields:** the `history_summarised` event; `summarise` on `session_start`.
- **`qm replay <session> --summarise <share> [--keep <n>]`** estimates summaries on a session recorded without them,
  one strategy at a time (not with `--mask`), and refuses a session that already recorded one.
- **No default changes here.** Turning summaries on by default would be a change to ADR-0002, and needs its own ADR,
  evidence from `evals/token-efficiency/history` on a real model, and the rebuild check passing on those records.
