# Switching model mid-session

A session may switch its provider, model, thinking level or context window from the composer between turns. A **Model Switch** is recorded as a `model_changed` event and applies from the next request. This supersedes ADR-0008 ("One model per session"), which deferred the switch until handoffs existed. They exist now, and a handoff is too heavy for "think harder on this one".

**Decisions:**
- **Between turns only.** A switch while a turn runs is refused: the API answers 409, the runner throws `TurnRunningError`, and the button is disabled. It applies from the next message. Applying it after the running turn was rejected: a queued switch nobody can see is harder to reason about than a disabled button.
- **Recorded before it applies (ADR-0003).**
  - `model_changed {provider, model, wire, thinking, contextLimit?}` is appended before the next request.
  - `modelInEffect(events, before)` (src/model-switch.ts) reads the model in effect at any point: `session_start`, then the last `model_changed`. Continue, the session list, Handoff, the context report and the **Rebuild Check** all use it.
  - A continued session reconnects to the model it ended on.
- **Pi's transform-messages does the conversion.** A reply sent to a model other than the one that wrote it has its thinking sent as plain text, redacted thinking dropped, tool-call ids normalized, failed replies skipped and orphaned calls answered.
  - The Rebuild Check reads each request against the model and wire in effect when it was sent. Thinking from another model counts as reply text, and on chat completions a reply's text parts count as one string.
  - Records from different wires rebuild with `[]`.
- **The tool set stays fixed (ADR-0006).** A switch changes the model, not the tools. The same definitions are sent, on the new wire's format.
- **Thinking levels come from Pi** (`getSupportedThinkingLevels`). An omitted level is clamped to the nearest the new model supports. A model that cannot reason gets `off`. A level the model lacks is a 400.
- **Context windows come from the model's own data only, capped by what the provider enforces:**
  - Anthropic: Pi's `contextWindow`;
  - Copilot: `max_prompt_tokens`, else `max_context_window_tokens`;
  - Codex: the listing's `context_window` and `max_context_window` (ADR-0011), else Pi's table.
  - The choice sets the meter's context limit, and with it the context warnings and the Handoff trigger.
- **The cache warning** is skipped on the first turn after a switch. A new model starts with a cold cache, and the switch is the reason, not a fault.
- **The new-session API** takes the same `thinking` and `contextWindow`, checked the same way.

**Rejected:**
- **The `context-1m-2025-08-07` beta header.** No model data says which models take it. Pi already lists the 4.6+ models at 1M natively. Setting it through `model.headers` would replace Pi's own `anthropic-beta` list.
- **Offering windows no listing gives** (for example 1M for every Codex model): the backend refuses past its enforced ceiling.
- **Repricing the switched turn at the old model's rates:** each turn's usage keeps its own provider and model.

**Consequences:**
- A session's cost total across providers is not one figure: `addCosts` refuses to mix providers, as ADR-0008 foresaw. The total lists each provider's part side by side (`SessionTotal.costs`), and names a provider whose price is unknown rather than calling the whole total unknown. Per-turn costs stay exact.
- The new-session form and the Handoff panel offer the same choice at the start: the picked model's thinking levels and context windows, checked by the core as at a switch (`withStartChoice`).
- The first request after a switch pays full input price for the whole history at the new rates.
- `POST /api/sessions/:id/model` is the only way to change a running session's model. A message carrying a model is refused, with a pointer to it.

## Amendment (milestone twelve)

ADR-0026: every `model_changed` records its `reason` (`developer`, `role`, `fallback`, `budget`). A **Fallback** is the one switch made within a turn: after a rate limit or overload that outlasted the retries, recorded before the request it applies to.
