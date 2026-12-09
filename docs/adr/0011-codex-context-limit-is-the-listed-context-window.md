# A Codex model's context limit is its listed `context_window`

The Codex model listing gives two figures for each model: `context_window` (272,000 or 500,000) and `max_context_window` (872,000 for every model on 2026-12-09). Quartermaster measures a Codex session's context share, its warnings and the automatic Handoff against `context_window`. The backend enforces only `max_context_window`: ticket 10's run had a 319,255-token prompt accepted on a model listed at 272,000, and a 950,000-token prompt refused before the reply began, with an `error` event whose code is `context_length_exceeded`.

## Considered Options

- **`max_context_window`.** Rejected: it is the hard ceiling the backend refuses past, not the window the model is offered with. Every model lists the same figure, so it says nothing about the model, and a Handoff at 80% of it would come at nearly 700,000 tokens, long after the model's own window and at the cost of every turn in between. The Codex command line sizes its context to `context_window` too.
- **Copilot's rule (ADR-0004): the lower, prompt-side figure.** That is this choice: of the two figures, `context_window` is the one a session should stay within.

## Consequences

A Codex session can go past 100% of its context share and keep working; the share line then reads above 100%, which says the session is past the model's offered window, as intended. The automatic Handoff fires on time against the window the model is offered with. A real overflow happens only past `max_context_window`; `qm` recognises its in-stream `error` event as a context overflow, both for the failure line and for the Handoff's rule-built fallback.
