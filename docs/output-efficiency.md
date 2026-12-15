# Output efficiency (experimental)

Inspector → Usage → Output profile separates output totals from reconstructed character counts. Look for long old-text arguments and repeated lines. These are clues, not token savings. Under Cost by worker, check the entire session tree before tuning the chief. Opening a profile reads one session on a report worker.

## Opt in separately

- Settings → `tools.interface` → `compact` affects **new** sessions. Normal exact edits and full task lists still work. A complete numbered read (`offset` or `limit`, at most 65,536 displayed characters with room for a marker) can supply `[snapshot …]`. `edit` can send `range: "<snapshot>:12:20"` instead of `oldText`. Use the same path and latest numbered read. Coordinates are inclusive; the final line ending stays outside the replacement. The selected text must be unique, including overlapping matches. The full file hash must still match; ordinary approvals and checkpoints apply. Read again after a change or resume.
- After sending `tasks.items`, send `statuses: "dwp"` for done, working, pending in the same order. Send the full list to replan, clear or resume. The chief's compact worker frame asks for findings rather than repeated logs. Existing user/project worker prompts take precedence. These extra schema fields can cost more input on small jobs.
- `adaptiveThinking` defaults to false. With checks and model notifications enabled, a newly failed required check can raise the next correction turn one supported step. The checks report records the boost. Off and maximum effort stay put. A fallback uses its own selection. This can **increase** spend. It never silently lowers the selected effort.

## Compare verified runs

Use a disposable trusted fixture repo. Eval runs tools unattended at the yolo permission level. Model requests can be billable. Prepare the fixture as in `evals/token-efficiency/interfaces/README.md`. Use the same build and model, and control the provider cache conditions. Do not change pricing overrides between runs.

```text
qm eval run evals/token-efficiency/interfaces --trials 3 --set tools.interface=default --label baseline
qm eval run evals/token-efficiency/interfaces --trials 3 --set tools.interface=compact --label compact
bun scripts/efficiency.ts <baseline-run.json> <compact-run.json> 0.40
```

The script reads local captures; it does not call a model. Exit 0 means output per verified completion met the target, cost per verified completion fell, and no task saw more failures in any outcome category. Exit 1 means regression or missed target; 2 means inconclusive. All attempts contribute usage, including started workers. Old captures, local counts, missing evidence and incomparable billing units cannot establish savings. Check input, cache reads, elapsed time and retries too. A scripted provider tests arithmetic, not real savings.

For a separate adaptive trial, keep the interface and initial effort fixed. Give both runs the same `task.json` with an optional `recoveryPrompt` such as `Repair the newly failing required check.` This allows one additional turn only on a new required failure, inside the original timeout. Compare `--set adaptiveThinking=false` against `--set adaptiveThinking=true`.

Three repetitions are a smoke test. Before changing defaults, counterbalance run order, include large edits, delegated and long-context tasks and independently review correctness. No gate can infer hidden reasoning, guarantee cache parity or prove equivalent quality from passing checks alone.
