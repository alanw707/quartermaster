# Output efficiency: independent review, 2026-12-15

Two independent read-only reviews, cross-checked against the combined UI worktree (paths relative to `ui-combined/`). No live session data or benchmark runs. Neither 30% input nor 25–40% output savings is established.

## Accounting

- [GitHub rates](https://docs.github.com/en/copilot/reference/copilot-billing/models-and-pricing) match `prices/copilot.json:21–23` for Sonnet 5 ($2/$10) and GPT-5.3-Codex ($1.75/$14), per million uncached input/output. Premium per token does not establish share of spend.
- [OpenAI reasoning](https://developers.openai.com/api/docs/guides/reasoning/) counts reasoning as output. OpenAI SDK `resources/responses/responses.d.ts:4963,4987` exposes the subset; Pi `dist/providers/openai-responses-shared.js:432–439` reports aggregate output to `src/cost.ts:146`. Don't double count, infer hidden reasoning from text length or generalise to every provider.
- `src/context/replay.ts:15–24` estimates input at characters/4 along recorded trajectories. It cannot establish actual behaviour, cache effects or saved money. `src/eval/run.ts:386–390` reads one session record; reconcile child records via `src/workers/tree-cost.ts` before using eval for delegation. Keep unpriced, estimated and notional figures distinct.

## Engineering

- `src/tools/edit.ts:28–49` already accepts a small unique substring and checks freshness. Compare minimal exact edits against optional snapshot-bound ranges only on large deletions, replacements and ambiguous spans. Use last-read snapshot, reject stale/unseen ranges, preserve permissions, checkpoints and undo. Test CRLF, repeated lines and concurrent changes. No extra per-line hashes by default.
- `src/workers/jobs.ts:138–157` already appends checks and diffs. Ask for conclusions, evidence pointers, risks and questions, not repeated machine facts. Findings before large diffs could reduce truncation; fetched diffs primarily change **input**. `prompts/tools/tasks.md` requires full lists; try status-only deltas if material. Keep failure evidence accessible in CLI and UI.
- `evals/token-efficiency/interfaces/README.md` already has tool comparison arms and two verified tasks. First estimate the removable output share locally by category, without storing content. Then compare one change at a time, alternating baseline and candidate, three repetitions per task (12 pilot sessions). Match model, revision, effort and cache conditions. Extend to large edits, delegation, failed checks and long contexts before rollout. Include all attempts in cost / verified successes, compare success, retries, latency and blind review separately. A pilot cannot prove quality parity. Defer DSL and effort changes.
