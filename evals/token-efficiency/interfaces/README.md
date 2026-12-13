# Tool interfaces: today's tools, shortened descriptions, one `file` tool

Milestone 7B's evaluation of the tool interface (ticket 05): does a smaller definition of the same tools cost less
per verified task, without more errors? The same tasks run three times, once in each arm of `tools.interface`, and
`qm eval compare` sets two runs side by side.

| Arm | `tools.interface` | What the model is sent |
| --- | --- | --- |
| default | `default` | Today's tools and descriptions. |
| short | `short` | The same tools and schemas, each built-in described in a sentence or two (`prompts/tools/short/`), every rule kept. |
| file | `file` | One `file` tool (`op`: read, write or edit) in place of `read`, `write` and `edit`, where `read` was (`prompts/tools/file.md`). It runs the same three handlers and is decided by the same permission checks; the other tools are as they are. |

Each arm's definitions are fixed when its session starts and recorded in `session_start.tools` (ADR-0006); a
continued session keeps its arm whatever the setting says later. Their sizes are pinned in `test/tool-budget.test.ts`:
5,611 characters for `default`, 4,960 for `short`, 5,406 for `file`, in a folder without memory or TypeScript.

| Task | What it asks |
| --- | --- |
| `1-two-file-bug` | The cart's total is wrong for two reasons in two files: quantities are ignored (src/cart.ts), and a discount percentage is taken as a fraction (src/discount.ts). |
| `2-rename-config` | Rename the config field `timeout` to `timeoutSeconds` in config.json and in every source file that reads or names it. |

Both are reading and editing across several small files: what the three arms differ in. Each is proved by two checks
run in the trial's worktree: `bun test` (the project's own tests, passing before and after) and the task's own
`bun test ./checks/<task>.check.ts`. The project has no dependencies and no `tsconfig.json`, so there is no setup, and
no arm gets the code tools.

## The repository

The project is `project/`. The tasks start from a git repository made from it, `repo/`, which is not kept in
Quartermaster's repository. Make it once:

```
bun evals/token-efficiency/interfaces/make-repo.ts
```

It is made with git's plumbing, LF line endings, and a fixed author and date, so its one commit is the same on every
machine and is the one the tasks pin (`REVISION` in make-repo.ts, `revision` in each task.json). A change to
`project/` changes it: the script then says so, and the new hash goes in both places. The project's tests are kept
here as `tests/*.check.ts`, so that Quartermaster's own `bun test` passes them by; the repository has them as
`tests/*.test.ts`.

## Running it

From Quartermaster's folder, one run per arm, on one model:

```
qm eval run evals/token-efficiency/interfaces --trials 3 --label default
qm eval run evals/token-efficiency/interfaces --trials 3 --set tools.interface=short --label short
qm eval run evals/token-efficiency/interfaces --trials 3 --set tools.interface=file --label file
qm eval compare <the default run's id> <the short run's id>
qm eval compare <the default run's id> <the file run's id>
```

`--set tools.interface=<arm>` puts that setting over every trial's session settings; the run's `run.json` records it
(`settings.overrides`), each trial's `settings.tools.interface` says what its session had, and the comparison shows
it in its "Settings set" row. `--model <provider>/<id>` (or the config's provider and model) picks the model; keep it
and Quartermaster's revision the same across the three runs.

What the comparison reports, per task and in total: the outcomes and completion rate, time, tokens, cost and cost per
completed (verified) task; the requests, the cache read tokens and the share of prompt tokens read from cache; and,
from each trial's session record, the tool definitions every request carried (characters, about a quarter of that in
tokens), the tool calls and their arguments' characters, the tool errors, the calls retried after an error (the same
tool, or the same `file` op, called right after one failed), and the requests retried. A trial's record is linked
from its line.

**A real run costs money.** On a provider that is not on this machine, `qm eval run` first prints an estimate, from
earlier runs of the same tasks and model when there are any, and asks before anything runs; `--yes` does not ask. Two
tasks, three arms, three trials each is 18 sessions. Real runs are for the developer; the tests run the suite over the
fake provider only (`test/interface-eval.test.ts`).
