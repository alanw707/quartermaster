# Milestone nine grilling: Verification and evaluations

Started 2026-12-12 from the roadmap section of the same name. Every question was answered with its default (the recommendation), at the developer's request.

## Facts found

- No "check" concept exists in the core. The model runs tests through `shell` like any command, and nothing reads its result.
- Milestone eight records each session's starting state (HEAD and dirty files) and every file change (`file_changed`). A check result can be tied to exactly the file state it ran on.
- Permission rules (`src/permission-rules.ts`, `.quartermaster/permissions.json`) decide which commands run without asking.
- Sessions can be run headless by `qm run` with the fake provider or a real one; records hold model, settings, tokens and cost (notional or billed, ADR-0008).

## Round 1: checks (answered: all defaults)

1. **Where a project names its checks.** Options: a new file; the existing layered config.
   - **Default: the layered config** (`.quartermaster/config.json`, ADR-0012): `checks: { name, command, required?, timeoutSeconds? }[]`, plus `acceptance: string[]` for criteria in words. A user's config may add checks for every project; a project's replaces one of the same name.
2. **Who runs them.** Options: the model through `shell`; the harness itself.
   - **Default: the harness**, after a turn that changed files and on demand (`/verify`, a button). They run under the same permission rules as `shell`: a check the rules would ask about asks. They run in the session's folder, recorded as `check_run { name, command, exitCode, durationMs, outputRef, fileState }`. The model sees the results as a recorded user-role notice only when the developer sends them or auto-verify is on (`checks.tellModel`, default on), so it can fix what failed.
3. **What a result is tied to.** `fileState` is the SHA-256 of the sorted (path, hash) list of the session's changed files plus HEAD. A later `file_changed` makes every earlier result **stale**.
4. **Baseline.** At session start, if `checks.baseline` is on (default on for required checks under 2 minutes in total, otherwise asked once), each required check runs on the starting state and is recorded as `check_run { baseline: true }`.
5. **The verdict.** Per check: `pass`, `fail (new)`, `fail (already failing at start)`, `timeout`, `skipped` (not run, or declined at the permission prompt), `missing` (its command not found), `stale`. The change is **verified** only when every required check passes on the current file state. A check failing at the baseline and still failing is shown apart, never counted as a regression, and still blocks "verified" unless the developer marks it known (`checks.knownFailures`, recorded).
6. **Telling a failing test apart.** Exit code only, by default. A check may name a parser (`format: "tap" | "junit" | "bun" | "none"`); with one, failures are named per test, so "new" and "already failing" are per test, not per check.

## Round 2: where it shows (answered: all defaults)

7. **The app.** A Verification line in the live footer, beside the Working Line: "Verified" / "2 of 3 checks pass · typecheck failed (new)" / "Checks stale". It opens a Checks tab in the drawer: each check, its command, verdict, duration and output (folded), the baseline beside it.
8. **The model's claim.** When the model's final reply says the work is done or tests pass, and the latest verdict is not verified, the Exchange marks the reply with "Not verified" and the verdict. Detected by the verdict alone, not by parsing the claim: every final reply of a turn that changed files gets the mark when unverified.
9. **CLI.** `qm verify [session]` runs the checks in the session's folder and prints the verdict; `qm run` prints the verdict after each turn that changed files.

## Round 3: evaluations (answered: all defaults)

10. **A task.** A folder `evals/<task>/` with `task.json`: `repo` (a path or git URL), `revision`, `prompt`, `checks` (as above), `timeoutMinutes`, `setup?` (a command). Tasks live in the Quartermaster repository at first (`evals/`), and any folder can be pointed at.
11. **A run.** `qm eval run --suite evals/ --model <provider/model> [--trials 3] [--label candidate]`. Each trial: a clean worktree at the revision (milestone eight's worktree code), `setup`, then a headless session with the prompt, permission level yolo inside the worktree, then the checks. Recorded: model, settings, harness version, trial number, the session id, the verdict, time, tokens, cost (notional and billed apart), and human interventions (none in a headless run; counted when a run is attended).
12. **Outcomes per trial.** `completed` (verified), `failed` (checks fail), `false claim` (the model said done, unverified), `regression` (a check passing at the revision now fails), `timeout`, `error`.
13. **A comparison.** `qm eval compare <run-a> <run-b>`: per task and in total, completion rate, regressions, false claims, median time, tokens and cost per completed task, each linked to the underlying session records; written as Markdown and shown in the app's Suggestions view under "Evaluations".
14. **Costs.** Real providers cost money: `qm eval run` prints the estimated cost from the last run's figures and asks before starting unless `--yes`. The fake provider can run the suite for free with scripted replies (`--provider fake`), which is how the done-when fixture is tested.

## Not in this milestone

Visual checks (milestone fourteen), Chief and workers running checks (milestone ten), parsing test output beyond the named formats, a hosted leaderboard.
