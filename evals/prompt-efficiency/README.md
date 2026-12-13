# Prompt comparison

Run from the candidate checkout with dependencies installed. Both arms use the same
Almanac revision, task files and acceptance checks. Use a clean sibling worktree
for the baseline rather than switching branches under another session.

```powershell
git worktree add --detach ../qm-prompt-baseline 03757bc
bun install --cwd ../qm-prompt-baseline --frozen-lockfile
bun evals/token-efficiency/tasks/make-repo.ts
bun evals/prompt-efficiency/scripted.ts ../qm-prompt-baseline
bun evals/prompt-efficiency/scripted.ts .
```

## Fixed replies (offline provider)

The existing eval runner executes real tool calls, typecheck, tests and a task-specific
check in disposable worktrees. The script uses a temporary home and a local fake
provider. It requires each acceptance check to fail before edits and pass afterward.
Dependency setup may need the package registry. The fake provider estimates input
as `ceil(request bytes / 4)` per request, including history and tool definitions.

| Task | Requests per arm | 03757bc estimated input | Candidate estimated input | Verified |
| --- | ---: | ---: | ---: | --- |
| Truncation fix | 3 | 8,761 | 8,548 | both |
| Money formatting in three files | 7 | 21,268 | 20,771 | both |
| Local release preparation | 6 | 16,278 | 15,852 | both |
| Total | 16 | 46,307 | 45,171 | 3/3 each |

These runs saved 1,136 estimated input tokens (2.45%). Paths and rounding can
vary. Neither arm had skills or memory. Identical scripted actions deliberately
exclude planning calls. This measures request size, not model behavior, real
cache reuse, billed cost or coding quality. No release was published.

## Live behavior comparison (not run)

Use an isolated environment: the existing eval runner uses unattended `yolo`
permissions inside its worktrees, not a security sandbox. Live runs can incur
charges or consume quota. Keep the confirmation prompts. Use the same provider,
model, settings and clean prompt overrides for both arms. From the candidate:

```powershell
$model = 'provider/model-id' # replace with the chosen model
bun ../qm-prompt-baseline/src/cli.ts eval run evals/prompt-efficiency --model $model --trials 3 --label baseline
bun src/cli.ts eval run evals/prompt-efficiency --model $model --trials 3 --label candidate
bun src/cli.ts eval compare <baseline-run-id> <candidate-run-id>
```

Compare verified completions, false claims, regressions, requests, input and cache
reads, and cost per verified completion (keep notional prices separate). Review
records and diffs blind to the arm: check scope, test integrity and whether any
visible list communicated meaningful progress without stale tasks or busywork.
Do not adopt on size alone if verification or progress quality worsens.
