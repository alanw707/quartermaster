# History strategies: full history, result references, Handoffs, a summary

Milestone 7B's history-strategy comparison (ticket 05): what does it cost to finish a long task when the
conversation is sent whole, when old tool outputs go as references, when a Handoff starts a new session, and when
the older messages go as one summary? The same three tasks run once per arm, and `qm eval compare` sets two runs
side by side: outcomes, time, tokens and cost per verified task. No default changes on this evidence alone
(ADR-0002, ADR-0028).

| Task | Starts at | What it asks |
| --- | --- | --- |
| `1-exports` | `base` | Read every file under src/ and write docs/EXPORTS.md, a line for each exported function. |
| `2-rename-field` | `base` | Rename Shipment's `qty` to `quantity` in all ten zone modules, the index and the tests. |
| `3-fix-zones` | `bugs` | `bun test` fails in three zones, each for a different reason; fix the code, not the tests. |

Each task needs many reads of large files: the ten zone modules hold a 200-row rate table each (about 11,500
characters, ≈ 2,900 tokens), so a task reads ≈ 30,000 tokens of source before it writes anything. Each is proved by
`bun test` (format `bun`) and, for the first two, the task's own `bun test ./checks/<task>.check.ts`; the third also
checks the tests were left alone (`git diff --exit-code HEAD -- tests`). No setup: the project has no dependencies.

## The arms

| Arm | Label | What it sets |
| --- | --- | --- |
| Full history | `full` | Handoffs off (`handoff.contextShare=null`), masking and summaries off. |
| Result references | `references` | Masking (ADR-0020) past 5% of the capped limit, the newest 4 tool results kept. |
| Handoffs | `handoffs` | The defaults: a Handoff at 50% of the capped limit, auto-continue on. |
| Summary | `summary` | History summaries (ADR-0028) past 5% of the capped limit, the newest 8 messages kept. |

The thresholds are low on purpose: at the default `contextCap` of 0.9, 5% of a 200,000-token limit is 9,000
tokens, which these tasks pass after three or four reads, so the references and summary arms change what is sent
several times in a task. At the defaults (masking and summaries past 37.5% of the capped limit) nothing here would
differ. A batch, of either kind, runs only when it saves at least 5% of the capped limit, and each breaks the
prompt cache once.

**The Handoffs arm sends what full history sends.** A Handoff is judged at the end of a turn, and an evaluation
task is one turn (one prompt), so no Handoff fires inside a trial; the evaluation runner does not follow a Session
Chain either. The arm is listed so the four strategies sit side by side, and to show exactly that: within one long
turn, Handoffs do not reduce what a task costs. Comparing Handoffs on multi-turn work needs recorded sessions and
`qm replay`, not this suite.

## The repository

The project is `project/` (`base/`, the depots, and `bugs/`, the three zone modules that replace base's for the
third task). The tasks start from a git repository made from it, `repo/`, which is not kept in Quartermaster's
repository. Make it once:

```
bun evals/token-efficiency/history/make-repo.ts
```

It is made as the code-intelligence suite's is: git's plumbing, LF line endings, a fixed author and date, so its
commits are the ones the tasks pin (`REVISIONS` in make-repo.ts, `revision` in each task.json). A change to
`project/` changes them; the script then says so. The project's tests are kept here as `tests/*.check.ts` and are
`tests/*.test.ts` in the repository.

## Running it

From Quartermaster's folder:

```
qm eval run evals/token-efficiency/history --set handoff.contextShare=null --set masking.on=false --set history.summarise=false --label full
qm eval run evals/token-efficiency/history --set masking.on=true --set masking.contextShare=0.05 --set masking.keep=4 --label references
qm eval run evals/token-efficiency/history --label handoffs
qm eval run evals/token-efficiency/history --set history.summarise=true --set history.contextShare=0.05 --set history.keep=8 --label summary
qm eval compare <the full run's id> <the references run's id>
qm eval compare <the full run's id> <the summary run's id>
```

Each run's `run.json` records its `--set`s (`settings.overrides`), and each trial's `settings` what its session had.
`--model <provider>/<id>` picks the model and `--trials N` repeats each task: a single trial of each says little.
To see what an arm changed inside a trial, open its session in the Inspector: a masking batch or a summary is named
as the cause of the cache miss it made, and `qm replay <session> --mask <share>` or `--summarise <share>` estimates
either on a session recorded without it.

**A real run costs money.** On a provider that is not on this machine, `qm eval run` first prints an estimate and
asks before anything runs; `--yes` does not ask. Three tasks, four arms, three trials each is 36 sessions. The
tests run the first task under each arm over the fake provider only (`test/history-eval.test.ts`).
