# Roles, opt-in fallbacks recorded with their reason, and budgets per tree

See [ADR-0039](0039-specialist-agents.md) for specialist model routing and provider permissions.

Every session used one model chosen by hand, a rate limit stopped work, and nothing stopped a session or a tree of workers from spending without limit. Milestone twelve makes routing a setting: a **Role** maps a kind of work to a model, a **Fallback** the developer listed carries a turn past a rate limit or an overload, and every model change says why in the record.

## Decisions

- **Settings, layered (ADR-0012), under `models`** (src/model-roles.ts):
  - `models.roles`: `{ [role]: "provider/model" }`, replaced whole. `explore`, `implement` and `review` are the documented roles; any name of a letter then letters, digits, `-` or `_` will do.
  - `models.pin`: one `"provider/model"` for every role and every default, or null.
  - `models.fallbacks`: `[{ from, to, on? }]`, replaced whole. `from` and `to` are a role or `provider/model`; `on` is `"rate_limit"`, `"overloaded"` or both (the default).
  - Each is checked as it is loaded: a wrong value names the file and what is wrong, as every setting does.
- **A choice is a role or `provider/model`.** `resolveModel` (pure) resolves a role through the pin first, then `models.roles`; `provider/model` stands as written, since the developer or the chief named it. A role the settings do not map is a problem in words naming the roles they do map. Whether the model is reachable is the gateway's to say, as before: `connect`, or for a worker job `listModels` for a logged-in provider (ADR-0023).
- **Where roles choose:**
  - The composer's model menu lists the session's roles first (through the pin); picking one posts `{ role }` to `POST /api/sessions/:id/model`.
  - A worker job's `model` may be a role; the worker's `session_start.role` names it.
  - A new session with no model chosen (`qm run` with neither flag, the new-session form's defaults) starts on the pin, else the `implement` role, else the `provider` and `model` settings.
- **Every `model_changed` records `reason`:** `{ kind: "developer" }`, `{ kind: "role", role }`, `{ kind: "fallback", from, to, role?, error: { kind, status, message } }`, or `{ kind: "budget" }` (ticket 03). A record from before has none, which reads as the developer's. `modelInEffect` gives the reason and the role in effect (`session_start.role`, a role switch's, a fallback's; none after the developer's own pick).
- **Fallbacks are opt-in and taken only on a typed limit.** The gateway's retries run first, unchanged and recorded (ADR-0003). A request whose final failure is a rate limit (429, or an error typed `rate_limit_error`) or an overload (529, or a 5xx that says overloaded) is a `RateLimited` or `Overloaded` (`ProviderLimitError`, src/retry.ts). On one, the runner takes the first listed fallback whose `from` is the model in effect or its role and whose `on` has the kind. Then it records `model_changed { reason: fallback }` and goes on with the turn from the message before the failed reply, mid-turn included. Never on any other error, never to a model not listed, never to a provider that is not logged in, and never back to a model already tried in the turn. A chain (the fallback rate-limited too) follows the rules from the fallback.
- **The failed reply stays in the record**, and Pi never sends a failed reply, so the Rebuild Check holds across the switch: each request is read against the model in effect when it was sent (ADR-0018).
- **Each part of a turn keeps its own model's usage.** When a fallback is taken after the old model answered part of the turn, that part is recorded as its own `turn_usage` at the old model's prices before the switch.
- **Shown as a quiet line:** "Switched to … after a rate limit on provider/model", in the exchange, kept in sight inside its turn, and on the command line. A listed fallback that could not be taken is named after the turn's failure line, with why.
- **Budgets apply to the whole Session Tree** (tickets 03 and 04): `budgets: { session?, tree?, day? }`, checked before every request, pausing new requests in every session of the tree at the next request boundary. Unknown prices count tokens and are shown as unknown, never as zero.

## Budgets (ticket 03)

- **One unit per budget, never mixed:** each of `budgets.session`, `budgets.tree` and `budgets.day` is `{ amount, unit, notional? }` or null. A money budget counts billed costs, or notional ones with `notional: true`, never both; credits count in USD through the price table's `alsoIn`. A token budget counts every turn's tokens.
- **Unknown prices are counted apart:** a turn with no price is in no money figure; the budget counts its tokens and says "price unknown" (ticket 04).
- **Pure and rebuilt from the record:** `budgetState` (src/budgets.ts) reads only `turn_usage` and `budget_decided` events, so the record gives the same state. The running turn's figures so far count too, so a long turn is judged before it ends.
- **Checked before every request:** the runner wraps the stream it hands the loop, reading the connection in effect at each call, so a fallback's requests are checked too. A chief and its workers share one `TreeBudget` (src/budget-ledger.ts).
- **Asked once for the tree:** the request that finds a budget reached records `budget_reached` and waits; the chief asks the developer (`qm run` on its input, the app as a prompt in the Exchange) and records `budget_decided`. Every other session of the tree waits on the same answer. A raise goes on; a stop ends each session's turn at its next request, with nothing sent and no failure, until the developer's next message. A budget never switches the model.

## Considered Options

- **Fall back on any failed request.** Rejected: a bad request or a refused key does not pass on another model, and a switch nobody asked for would surprise the developer.
- **Fall back automatically to any logged-in model.** Rejected: the developer chooses which models may stand in, and the record says each time.
- **Fall back before the gateway's retries.** Rejected: a passing 429 usually passes within them, on the model the developer chose.
- **A pin that overrides a model named outright.** Rejected: `provider/model` is an explicit choice, by the developer or the chief; the pin answers for roles and defaults.
- **Start a new turn on the fallback.** Rejected: the developer's message was already sent; the turn goes on, and the record shows the switch inside it.

## Consequences

- A fallback after part of a turn adds a `turn_usage` mid-turn: a turn may have two usage lines, one per model. A worker's `tokenLimit` counts the part since the fallback.
- The session stays on the fallback after the turn; the developer switches back from the menu.
- The `delegate` tool's `model` description names roles (49 characters more in the tool definitions).

## Reservation update, 12 December 2026

Every HTTP retry must pass the budget gate, including credential renewal. An opt-in hard token or price limit requires a model ceiling and a comparable local rate. The budget_reserved record precedes dispatch. A budget_settled record links its sequence number to a confirmed rejection or to cumulative usage for the running turn. Final turn_usage replaces provisional figures. Missing metering leaves the reservation in place. A calendar limit checks other active and trashed records under a local file lock during admission. The lock is released before a prompt or network operation. The model provider still controls its actual billing.

## Worker admission and cancellation

Worker model restrictions apply after role resolution, on continuation and on fallback. Cancellation during a baseline prevents the generation that would have followed it. A worker leaves the live budget ledger when its session ends. At the next admission Quartermaster refreshes the tree from changed records, including any worker continued in another process. Request counts and hard tree limits use the same local lock as calendar limits. A pending reservation consumes capacity until the corresponding request or settlement replaces it.

## Local Auto selection for a live main session

A user-approved list associates each provider and model with a completed paid evaluation. A project cannot grant that authority. Explicit selection in the CLI or desktop activates one objective until a manual switch, a fallback or a new session. Re-read the evidence before sending ordinary messages. Reject inconsistent cohorts, unknown prices or capacity and stale evidence instead of silently sending a draft to another provider. An unavailable login excludes that model. Recheck the winner's connected context window and the session revision before applying a change.

For each candidate, reprice all observed trials and add the estimated current prompt for each attempt. Divide by verified completions. Only the current model gets credit for possible reuse, limited to cache reads reported by a single-request preceding turn. Economy sorts by this estimate. Quality sorts by verified fraction first. Balanced sums cost and elapsed time per success, each divided by its maximum among eligible candidates. Ties favour lower cost, higher verification and continuity. These are estimates based on the supplied task set. No model classifies a draft or grades its difficulty. Keep manual selection as the default.

Record a change with its objective, estimate, unit and evaluation ID. Record a repeated decision to stay as `model_routed`. Keep a separate permission boundary for fallback destinations throughout the turn. The hard budget check still runs before dispatch.
