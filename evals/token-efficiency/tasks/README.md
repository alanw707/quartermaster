# Token efficiency: the fixed tasks and the before/after report

Milestone 7B's report (ticket 06): does each token-saving change lower the cost of a *finished* task? Four fixed
tasks, one of each kind the ticket names, run once with no change (the baseline) and once per change, each change
switched on by its `--set` lines. `qm eval report` then sets each change's run beside the baseline, adds the replay
estimate over the baseline's recorded sessions, and makes the adoption decision.

| Task | Starts at | What it asks | Kind |
| --- | --- | --- | --- |
| `1-noisy-tests` | `noisy` | Four of 265 tests fail; every test prints what it checked, so `bun test` prints about 65,000 characters. Fix the code. | noisy tests |
| `2-repeated-reads` | `long-file` | Four conversions in `src/units.ts` (1,411 lines, 45,000 characters, too long to read whole) are wrong, far apart; fix each. | repeated reads |
| `3-edits` | `base` | Make `invoice.ts`, `receipt.ts` and `report.ts` format money with `formatMoney` (seven edits in three files). | edits |
| `4-long-conversation` | `base` | Five steps in one prompt: add `median`, its tests, its line in the sales report, its place in the README, then typecheck and test. | long conversation |

Each task is proved by three checks run in the trial's worktree: `bun run typecheck` (TypeScript 7, `tsc --noEmit`),
`bun test` (format `bun`), and the task's own `bun test ./checks/<name>.check.ts`, which fails at the revision.
Each trial's setup is `bun install --frozen-lockfile`.

## The repository

The project, almanac, is `project/` (`base/`, and one folder of replaced files per task revision). The tasks start
from a git repository made from it, `repo/`, which is not kept in Quartermaster's repository. Make it once:

```
bun evals/token-efficiency/tasks/make-repo.ts
```

It is made with git's plumbing, LF line endings and a fixed author and date, so its commits are the same on every
machine and are the ones the tasks pin (`REVISIONS` in make-repo.ts, `revision` in each task.json). A change to
`project/` changes them: the script then says so, and the new hashes go in both places. The project's tests are kept
here as `tests/*.check.ts`, so that Quartermaster's own `bun test` passes them by; the repository has them as
`tests/*.test.ts`.

## The changes

Each change is a row of `CHANGES` in `src/eval/changes.ts`: its `--set` lines, its replay flags, and what "no evidence
lost" means for it. A run is matched to its change by the settings it set (`settings.overrides` in its run.json).

| Change | Live run: `qm eval run evals/token-efficiency/tasks ...` | Replay estimate |
| --- | --- | --- |
| Baseline | (nothing set) | |
| Summarisers | `--set 'summarisers=["bun-test","tsc","collapse"]'` | `qm replay <session> --on bun-test --on tsc --on collapse` |
| Masking | `--set masking.on=true --set masking.contextShare=0.3 --set masking.keep=4 --set contextCap=0.1 --set handoff.contextShare=null` | `--mask 0.3 --keep 4`, the limit capped at 0.1 (see below) |
| `result_search` | `--set tools.result_search=true` | none: it changes what the model can do; live runs only |
| Tool interface: short | `--set tools.interface=short` | none: it changes the tool definitions; live runs only |
| Tool interface: file | `--set tools.interface=file` | none |
| History summary |  `--set history.summarise=true --set history.contextShare=0.3 --set history.keep=8 --set contextCap=0.1 --set handoff.contextShare=null` | `qm replay <session> --summarise 0.3 --keep 8` with the same cap as masking |
| Full history | `--set handoff.contextShare=null` | none: the history summary's other arm |
| Handoffs | not measurable by this runner: a Handoff is judged between turns, and the runner does not follow a Session Chain | |

The pending rows come from ticket 05's two other halves (tool interfaces; the history summary), built on other
branches: their row in `CHANGES` drops `pending` when they land.

**Masking's settings.** A masking batch must save 5% of the context limit (`MIN_BATCH_SHARE`): about 9,000 tokens on
a 200,000-token model, more than these short tasks' old outputs come to. So its run caps the limit at a tenth
(`contextCap=0.1`: 20,000 tokens), judges past 30% of that, keeps the newest 4 results, and turns the Handoff off
(at half the capped limit it would come first; the baseline's, at 90,000 tokens, is never reached here). The replay
estimate caps the recorded limit the same way, which `qm replay --mask` cannot: there, the same flags measure against
the whole limit and these tasks mask nothing.

## Running it

From Quartermaster's folder, on one model, three or more trials of each task (remote runs can consume subscription quota or incur charges. Each prints an estimate and asks first unless you pass `--yes`):

```
qm eval run evals/token-efficiency/tasks --model <provider>/<id> --trials 3 --label baseline
qm eval run evals/token-efficiency/tasks --model <provider>/<id> --trials 3 --label summarisers --set 'summarisers=["bun-test","tsc","collapse"]'
qm eval run evals/token-efficiency/tasks --model <provider>/<id> --trials 3 --label masking --set masking.on=true --set masking.contextShare=0.3 --set masking.keep=4 --set contextCap=0.1 --set handoff.contextShare=null
qm eval run evals/token-efficiency/tasks --model <provider>/<id> --trials 3 --label result-search --set tools.result_search=true
qm eval run evals/token-efficiency/tasks --model <provider>/<id> --trials 3 --label interface-short --set tools.interface=short
qm eval run evals/token-efficiency/tasks --model <provider>/<id> --trials 3 --label interface-file --set tools.interface=file
qm eval run evals/token-efficiency/tasks --model <provider>/<id> --trials 3 --label history-summary --set history.summarise=true --set history.contextShare=0.3 --set history.keep=8 --set contextCap=0.1 --set handoff.contextShare=null
qm eval run evals/token-efficiency/tasks --model <provider>/<id> --trials 3 --label history-full --set handoff.contextShare=null
qm eval report <baseline run> <summarisers run> <masking run> <result-search run> <short run> <file run> <summary run> <full run> --estimate --out .scratch/token-efficiency/report.md
```

`qm eval estimate-changes <run>` prints the replay estimates alone. `qm eval report` takes the baseline first, then any
change runs in any order; `--min-trials N` (default 3) is the fewest trials per task a decision needs on each side.

**The decision.** A change is adopted only if the cost per verified task falls with the pass rate unchanged or better,
no evidence lost and no permission changed (`decideAdoption` in `src/eval/adoption.ts`). Evidence lost (a failing test
or compiler error a recorded result showed and the change's would not, by replay) or a permission changed (the
permission level, a `permission*` setting, or more calls denied, from the runs and their records) is against a change
on any number of trials; a pass rate down or a cost that did not fall only on enough trials of one model and one harness
revision. Anything short of that is "not enough evidence".

The tests run the suite over the fake provider only (`test/token-efficiency-eval.test.ts`), with a scripted model that
does the same in every run: its figures prove the plumbing, not the changes.
