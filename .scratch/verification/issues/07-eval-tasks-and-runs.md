# 07: Evaluation tasks and runs

**What to build:** `task.json`; `qm eval run` with clean worktrees per trial, setup, a headless session, the checks, and `run.json` with model, settings, harness version, trials, outcomes (completed, failed, false claim, regression, timeout, error), time, tokens, cost split; the estimate and confirmation before a paid run. GLOSSARY: Evaluation, Trial.

**Blocked by:** 02, milestone eight 07 (worktrees)

**Covers stories:** 11, 12, 13, 15

**Status:** done (`src/eval/`: task.ts, run.ts, outcome.ts, estimate.ts, worktree.ts, cli.ts; tests `test/eval-task.test.ts`, `test/eval-run.test.ts`)
