# Spec: Verification and evaluations (milestone nine)

Tickets 01–09 implemented and exercised. Project checks, a verified Codex session and four tasks on two real models are covered in the [evaluation](../evaluation.md). See the [roadmap](../roadmap.md) for current acceptance criteria.

Labels: ready-for-agent

## Problem Statement

A model saying it is done and the harness verifying its work are two different things. Today:

- Nothing knows a project's checks. The model runs tests when it remembers to, and nothing reads the result.
- A failure that was there before the session looks the same as one the session caused.
- A check that passed before a later edit still looks like a pass.
- There is no way to tell whether a change to Quartermaster (a prompt, a context rule, a model) makes it better or worse at real tasks, beyond impressions.

## Solution

- **Checks** named in the project's config (typecheck, tests, build, with acceptance criteria in words), run by the harness under the existing permission rules, after a turn that changed files and on demand, each result recorded with the file state it ran on.
- **A verdict** that compares with the starting state: new failures, failures already there, timeouts, skipped and missing checks, and results made stale by a later edit. "Verified" only when every required check passes on the current state.
- **Shown everywhere**: a Verification line in the footer, a Checks tab in the drawer, a "Not verified" mark on a final reply of an unverified change, `qm verify`.
- **Evaluations**: a suite of coding tasks at fixed revisions, each run in a clean worktree, with model, settings, harness version and trials recorded, and a comparison of two runs per task and in total, linked to the session records.

## User Stories

1. As a developer, I want to name my project's checks and acceptance criteria in `.quartermaster/config.json`, so that Quartermaster knows what "done" means here.
2. As a developer, I want the checks run by the harness after each turn that changed files, under my permission rules, so that verification never depends on the model remembering.
3. As a developer, I want each check's command, exit code, duration and output in the session record, tied to the exact file state it ran on, so that a result is evidence, not a claim.
4. As a developer, I want required checks run on the starting state, so that a failure that was already there is never blamed on the session.
5. As a developer, I want a result made stale by a later edit shown as stale, so that a pass before the last change never reads as a pass now.
6. As a developer, I want "verified" only when every required check passes on the current state, with already-failing checks shown apart and markable as known, so that the word means something.
7. As a developer, I want the model told the check results in the open, so that it can fix what failed, with the notice in the record.
8. As a developer, I want the footer to say whether the change is verified, and a Checks tab with each check's verdict and output beside its baseline, so that I see the state at a glance and the evidence on demand.
9. As a developer, I want a final reply of an unverified change marked "Not verified" with the verdict, so that a confident "done" never stands alone.
10. As a developer, I want `qm verify` and `qm run`'s verdict line, so that verification works in the terminal too.
11. As a developer, I want evaluation tasks as folders (`task.json` with repository, revision, prompt, checks, timeout), so that a task is fixed and repeatable.
12. As a developer, I want `qm eval run` to run each task's trials in clean worktrees on a chosen model and record model, settings, harness version, trial, time, tokens and cost (notional and billed apart), so that runs are comparable.
13. As a developer, I want each trial classed as completed, failed, false claim, regression, timeout or error, so that "it finished" and "it was right" are different numbers.
14. As a developer, I want `qm eval compare` to report completion, regressions, false claims, time, tokens and cost per completed task, per task and in total, each linked to its session records, so that I can decide on evidence.
15. As a developer, I want an estimate and a confirmation before a paid evaluation run, so that a suite never spends money by surprise.

## Implementation Decisions

- **Config** (ADR-0012 layers): `checks: { name, command, required = true, timeoutSeconds = 600, format = "none" }[]`, `acceptance: string[]`, `checks.baseline` (default on), `checks.tellModel` (default on), `checks.knownFailures: string[]`.
- **`src/checks/`**: `runCheck(check, cwd, signal)` reuses the shell tool's process handling (spawn, tree kill, timeout); output goes through milestone seven's Output Store when present, else a file beside the record, referenced by SHA-256. The permission check is the same as `shell`'s, with `how` recorded.
- **Record events**: `check_run { name, command, exitCode?, timedOut?, skipped?, missing?, durationMs, outputRef, fileState, baseline?, tests?: { name, passed }[] }`; `checks_reported { verdict }` when results are sent to the model, as a user-role notice marked `by: "quartermaster"` (rebuilt from the record, ADR-0013).
- **`fileState`**: SHA-256 over HEAD and the sorted `(path, after)` of the session's `file_changed` events so far. Stale = recorded `fileState` differs from the current one.
- **`verdict(events)`** is pure: per check the latest result and its baseline, classed pass / fail-new / fail-known / fail-preexisting / timeout / skipped / missing / stale; `verified` = every required check passes on the current state.
- **Parsers**: `format: "bun" | "tap" | "junit"` name failing tests, so "new" is per test; `none` uses the exit code.
- **The app**: footer Verification line (ui/state, pure `verdictWords`); drawer tab Checks; "Not verified" mark on the last assistant reply of a turn with `file_changed` and no verified verdict; a "Verify" button and `/verify`.
- **Evaluations, `src/evals/`**: `task.json` schema; `qm eval run` creates a worktree per trial (milestone eight's `createWorktree`) at the revision, runs `setup`, starts a headless session (the `qm run` path, yolo in the worktree), then the checks; writes `evals/runs/<run id>/run.json` (model, settings, harness version, trials with session ids, outcome, time, tokens, cost split) — kept outside the repo under `~/.quartermaster/evals/` by default; `qm eval compare` writes Markdown and the app lists runs under Suggestions.
- **Costs**: before a run on a real provider, an estimate from earlier runs of the same tasks (or "unknown" with a token count only) and a confirmation unless `--yes`.

## Testing Decisions

- Pure: `verdict` over event lists (each class, stale after an edit, known failures, per-test with a parser), `fileState`, the parsers on fixture outputs, the comparison over two fixture runs.
- Runner/serve with the fake provider: checks run after a turn that changed files, asked about under `ask`, recorded, sent to the model, rebuild check passes.
- **The done-when fixture** (`test/verification.test.ts`): a temporary git repository with one test already failing; a session (fake provider) makes an edit that breaks a second test, then an edit after a passing check. The verdict reports the pre-existing failure, the regression, and the stale pass correctly.
- **Evaluations**: two fixture tasks and the fake provider; a baseline run and a candidate run (different scripted replies) produce a comparison whose figures and links match the records.
- UI: footer line, Checks tab, "Not verified" mark (Playwright).

## Out of Scope

Visual verification (milestone fourteen); checks run by workers (milestone ten); budgets across runs (milestone twelve); a hosted results page.

## Further Notes

- ADR-0022: "The harness runs the checks; a result is tied to a file state" — written in ticket 01.
- GLOSSARY: Check, Verdict, Verified, Evaluation, Trial.
