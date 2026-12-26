# Implementation plan: harness opportunities

Based on [the primary-source research](research-harness-opportunities.md) and a fresh-context review against current Quartermaster code. Items below are proposed, not implemented or benchmarked. Ship each phase independently where possible.

## 1. Harden MCP trust before expanding access

- Separate approval to activate a server from approval to invoke its tools. Cover lookup, invocation, and Settings refresh (`src/lookup.ts`, `extensions/mcp/index.ts`, `src/serve/extensible-api.ts`). Use cached catalogue data for discovery without starting a server; surface unavailable catalogues rather than silently activating them.
- Stop using server annotations as authorization. Scope durable approval to the effective configuration and its provenance; scope invocation exceptions to the specific tool. Do not migrate name-only grants to broader trust. Read-only workers must not prompt or acquire new permissions.
- **Acceptance:** Cold discovery and refresh cannot activate an unapproved server; activation does not imply invocation approval; project overrides and tool changes cannot inherit stale grants. Add defensive fixtures in `test/mcp-session.test.ts`. Keep current permissions unchanged for non-MCP tools.

## 2. Move the Activity card independently

- Anchor the wide card just left of the composer without changing the chat column (`ui/style.css`). Retain the centered strip when the chat container is narrow or the details drawer is open. Keep the existing card and Workers drill-through, not a new pane.
- **Acceptance:** Check wide layouts with both sidebar states, the container breakpoint, and open/closed drawer states. No overlap or horizontal overflow. Keyboard activation still opens Workers (`test/ui-queue.test.ts`).

## 3. Prototype bounded read-only batching

- Behind an opt-in, allow only independent native `read`, `grep`, `find`, and `ls` calls. No shell, writes, MCP, nested batches, or dependence on another item’s result. Preserve each item’s existing restrictions and audit trail. Bound count, concurrency, time, and output; keep results ordered and include recovery references for compacted output.
- **Correctness gate:** Exercise mixed success/failure, cancellation, path restrictions, and retrieval of shortened evidence. Audit item-level behavior before running live evaluations.
- **Evaluation gate:** Compare serial calls, full-output batches, and compact batches on the same pinned tasks and model with matched cold/warm trials. Report verified completion, elapsed time, requests, recovery reads, and cost per verified task; distinguish actual from notional cost. Adopt only if cost per verified task improves without lower pass rate, evidence loss, broader permissions, or an unacceptable latency regression (`src/eval/adoption.ts`). Agree on a latency threshold before the trial.

## 4. Gate further work on evidence

- **Price-aware masking:** Validate that the chosen route distinguishes a cache miss from missing telemetry. Compare the current shared live/replay policy with a candidate that estimates the cost of invalidating a cached suffix. Preserve the current heuristic where telemetry is unavailable. Use replay to screen ideas and matched live runs to decide adoption.
- **Worker capability preflight:** Report unavailable capabilities before launch. Treat any scoped web-fetch capability as a separate permission design, not as a reason to loosen shell access.
- **External benchmarks and ACP:** Defer an external benchmark until an isolated, pinned grader is available. Defer ACP until there is a concrete editor integration to validate; keep the app-only server boundary intact.
