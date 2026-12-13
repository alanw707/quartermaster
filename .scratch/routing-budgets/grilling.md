# Milestone twelve, Model routing and budgets: grilling

Started 2026-12-12 from the roadmap section. Every question was answered with its default (the recommendation), at the developer's request.

## Facts found

- A session can switch its own model between turns (ADR-0018); workers can run on other models (milestone ten).
- Cost is per session and per Session Tree, each unit apart; some providers' prices are notional (ADR-0008).
- Retries are recorded; hidden retries are forbidden (ADR-0003).

## Questions (answered: all defaults)

1. **Roles.** Default: Three roles, `explore`, `implement`, `review`, each mapped to a `provider/model` in settings (`models.roles`), or one pinned model for all (`models.pin`). The chief picks a role per worker job; a session's own model is the `implement` role unless chosen otherwise.
2. **Fallbacks.** Default: Opt-in only: `models.fallbacks: { from, to, on: ["rate_limit", "overloaded"] }[]`. On a matching error the next request goes to the fallback, recorded as a `model_switch` with `reason: { kind: "fallback", error }`; never on other errors, never to a model not listed.
3. **Why a model changed.** Default: Every switch records its reason: `developer`, `role`, `fallback`, `budget`.
4. **Budgets.** Default: `budgets: { session?, tree?, day? }` in a unit (USD, or tokens for notional providers). Reaching a budget pauses new requests across the whole tree at the next request boundary: running tool calls finish, no new model request is sent, and the app asks to raise the budget or stop. Unknown prices count tokens, and the budget then says "price unknown".
5. **Unknown prices.** Default: Shown as unknown, never as zero, everywhere a cost appears.
