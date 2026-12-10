# One model per session

A session runs on one provider and one model from start to end. To move work to another model, the user starts a new session, from a handoff once handoffs exist (ADR-0002). Suggestions that a cheaper or stronger model would suit some work point to a new session, never to a switch mid-session.

Switching model mid-session discards the prompt cache: the next request pays full input price for the whole history, at the new model's rates. It also puts two price tables inside one session's cost, which breaks the rule that each cost figure carries one provider and unit.

## Considered Options

- **Allow a switch, showing the cost of the cache miss first.** Deferred, not rejected: it can be revisited with its own ADR once handoffs exist and real use shows whether a handoff is enough.

## Consequences

Model routing (a chief sending jobs to workers on other models) stays the way to mix models within one piece of work: each worker is its own session, with its own model and cost.

## Superseded (2026-12-10)

Superseded by ADR-0018: a session may switch model between turns, recorded as `model_changed`. The cost concern stands: costs of different providers are never added, so a session total across providers lists each provider's part side by side.
