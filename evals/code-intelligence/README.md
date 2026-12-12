# Code intelligence: with the code tools and without

Milestone eleven's evaluation (ticket 05): do `definition`, `references`, `diagnostics` and `rename` pay for
themselves against text search alone? The same four cross-file tasks run twice, once with the code tools and once
without them, and `qm eval compare` sets the two runs side by side: outcomes, time, tokens and cost.

| Task | Starts at | What it asks |
| --- | --- | --- |
| `1-rename` | `base` | Rename `formatPrice` (src/money.ts) to `formatMoney` everywhere, leaving report.ts's own `formatPrice` alone. |
| `2-signature` | `signature` | `discountFor` now takes one object: fix every caller, one of them imported under another name. |
| `3-unused-exports` | `base` | Make money.ts export only what other files import; delete what nothing uses. |
| `4-type-error` | `type-error` | The typecheck fails in cart.ts and report.ts; fix the cause, which is in the code they call. |

Each task is proved by three checks run in the trial's worktree: `bun run typecheck` (the project's own
TypeScript 7, `tsc --noEmit`), `bun test` (format `bun`), and the task's own `bun test ./checks/<task>.check.ts`.
Each trial's setup is `bun install --frozen-lockfile`, from bun's cache after the first.

## The repository

The project is `project/` (`base/`, the shop, and one folder of replaced files per task revision). The tasks start
from a git repository made from it, `repo/`, which is not kept in Quartermaster's repository. Make it once:

```
bun evals/code-intelligence/make-repo.ts
```

It is made with git's plumbing, LF line endings, and a fixed author and date, so its commits are the same on every
machine and are the ones the tasks pin (`REVISIONS` in make-repo.ts, `revision` in each task.json). A change to
`project/` changes them: the script then says so, and the new hashes go in both places. The project's tests are
kept here as `tests/*.check.ts`, so that Quartermaster's own `bun test` passes them by; the repository has them as
`tests/*.test.ts`.

## Running it

From Quartermaster's folder:

```
qm eval run evals/code-intelligence --label with
qm eval run evals/code-intelligence --set code.enabled=false --label without
qm eval compare <the with run's id> <the without run's id>
```

`--set code.enabled=false` puts that setting over every trial's session settings: a new session in a TypeScript
folder then gets no code tools, and the model has `grep`, `read` and `edit` alone. The run's `run.json` records it
(`settings.overrides`), each trial's `settings.code.enabled` says what its session had, and the comparison shows it
in its "Settings set" row. `--model <provider>/<id>` (or the config's provider and model) picks the model, and
`--trials N` repeats each task: a single trial of each says little.

**A real run costs money.** On a provider that is not on this machine, `qm eval run` first prints an estimate,
from earlier runs of the same tasks and model when there are any, and asks before anything runs; `--yes` does not
ask. Four tasks, two runs, three trials each is 24 sessions. The real comparison is part of milestone eleven's manual
check; the tests run the suite over the fake provider only (`test/code-eval.test.ts`).
