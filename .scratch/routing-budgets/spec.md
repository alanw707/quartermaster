# Spec: milestone thirteen, Model routing and budgets

Status: spec written 2026-12-12 from `grilling.md` (every default taken, at the developer's request); tickets 01–04 done (2026-12-12).

Labels: ready-for-agent

## Problem Statement

Every session uses one model chosen by hand; a rate limit stops work; and nothing stops a long session or a tree of workers from spending without limit.

## Solution

- Roles map work to models, or one pinned model.
- Opt-in fallbacks on rate limits only, recorded with their reason.
- Budgets per session, tree and day that pause new requests across the whole tree.
- Unknown prices shown as unknown.

## User Stories

1. As a developer, I want models chosen by role (explore, implement, review) or one pinned model, so that routing is a setting, not a habit.
2. As a developer, I want an approved fallback used only on a rate limit or overload, recorded with why, so that a limit does not stop work and never surprises me.
3. As a developer, I want every model change to record its reason, so that the record explains it.
4. As a developer, I want budgets that pause new requests across the whole Session Tree, so that workers cannot outspend a limit separately.
5. As a developer, I want unknown prices shown as unknown, so that a total is never falsely low.

## Implementation Decisions

- Settings: `models.auto`, `models.roles`, `models.pin`, `models.fallbacks`, `budgets` (layered config, ADR-0012).
- `model_switch` gains `reason`; the gateway raises a typed `RateLimited`/`Overloaded` the runner maps to a fallback only when listed.
- `budgetState(tree events)` (pure) sums cost by unit; the runner checks it before every request and records `budget_reached`; the serve layer pauses every session of the tree and asks.
- Cost displays use `formatCost` that renders unknown as "unknown".

## Testing Decisions

- A simulated rate limit (fake provider status 429) uses only the approved fallback, recorded with its reason; an unlisted error does not fall back.
- A tree reaching its budget pauses every member at the next request boundary.
- Pure: `budgetState`, role resolution, unknown prices.

## Out of Scope

Automatic model selection by task difficulty; provider-side budget APIs.

## Further Notes

- The opt-in evidence comparison and hard reservation extensions are described in ADR-0026. See [measurements and limitations](../evaluation.md).

- ADR-0026: fallbacks are opt-in and recorded; budgets apply to the whole tree. Written in ticket 01.
- New GLOSSARY terms: Role, Fallback, Budget.
