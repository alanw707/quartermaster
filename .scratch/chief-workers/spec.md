# Spec: Chief and workers (milestone ten)

Status: spec written 2026-12-12 from `grilling.md` (every default taken, at the developer's request); tickets 01–08 done (08, the done-when test, is `test/workers.test.ts`), 09 (the manual check) not started. Builds on milestones eight (worktrees, checkpoints, restore) and nine (checks, verdict).

Labels: ready-for-agent

## Problem Statement

One session does one thing at a time on one model. Separable parts of a piece of work wait for each other, a cheap model cannot take the simple parts while a strong one takes the hard ones, and there is no safe way to let two agents write at once.

## Solution

- A **Chief** delegates through a resident `delegate` tool: 1–4 jobs per call, run at the same time, each a **Worker** session of its own with its own record, model, cost and, when it writes, its own worktree.
- Each brief is Handoff-shaped (objective, acceptance criteria, dependencies, files in scope, limits); each report carries the worker's reply plus evidence the harness gathered: its diff and its verdict.
- Nothing is integrated without the developer: a Combined view shows every worker's diff, verdict and cost, highlights conflicts, and applies an accepted diff by patch, then verifies the combined state.
- Workers nest under their chief; cost is per session and per Session Tree; every worker request is recorded and verifiable.

## User Stories

1. As a developer, I want the chief to delegate separable jobs to workers that run at the same time, so that independent parts of a feature do not wait for each other.
2. As a developer, I want each worker to run on the model I or the chief choose, so that simple parts go to a cheap model and hard ones to a strong one.
3. As a developer, I want each brief to state its objective, acceptance criteria, dependencies, files in scope and limits, so that a worker knows exactly what done means.
4. As a developer, I want writing workers in their own worktrees, so that two workers never write into one checkout.
5. As a developer, I want a worker's permission prompts in the chief's tab, labelled, so that delegation never bypasses my rules.
6. As a developer, I want each report to carry the worker's diff, its verdict and its open questions, so that I judge evidence, not claims.
7. As a developer, I want to cancel a worker without losing what it did, so that a wrong turn costs only that worker.
8. As a developer, I want a Combined view with every worker's diff, verdict and cost, conflicts highlighted, and nothing applied until I accept, so that integration is my decision.
9. As a developer, I want the combined result verified after I accept, so that parts that pass alone are checked together.
10. As a developer, I want workers nested under their chief, each openable with its Inspector, and cost per session and per tree, so that I can see where the work and the money went.
11. As a developer, I want every worker request recorded and verifiable like any other, so that delegation keeps ADR-0003's promise.

## Implementation Decisions

- **`delegate`** (resident tool, `workers.enabled`): `jobs: { brief, model?, access, files?, timeLimitMinutes = 30, tokenLimit? }[]`, 1–4. It starts each worker in-process (the `Session` constructor with `startedFrom: { kind: "brief", chief, toolCallId, job }`), awaits all reports, and returns them as one result. Workers lack `delegate`.
- **Prompt file** `prompts/WORKER.md` frames the brief; its source and hash are recorded (ADR-0012).
- **Worktrees**: `access: "write"` → `createWorktree` from the chief's HEAD (milestone eight); `read` → the chief's folder at the read-only level.
- **Limits** stop a worker at the next turn boundary with `stopped`; the Handoff threshold makes it report instead of handing off.
- **Report**: last reply + diff of the worktree against its start + verdict (milestone nine) + open questions; the chief's `tool_result` is that text (milestone seven's preview if large); a check compares it with the worker's record.
- **Permissions**: worker prompts routed to the chief's live session as `permission_asked` with `worker: id`; the same rules file.
- **Combined view** (drawer tab Workers, or a panel under the delegate card): per worker diff, verdict, cost; pairwise conflict detection (same file, overlapping hunks); Accept applies by milestone eight's patching with conflicts shown; Discard removes the worktree on a yes; after an accept, the chief's checks run.
- **Tree**: `startedFrom.kind === "brief"` links worker to chief; `sessionTree(id)` like `chainOf`; sidebar nesting; `qm cost --tree`; the Usage tab's tree total by unit.
- **Cancel**: aborts the worker's turn (its interrupt), records `session_end { reason: "cancelled" }`, keeps the worktree.
- **ADR-0023**: workers are sessions linked to a tool call; one level; integration is by the developer's accept.

## Testing Decisions

- Pure: conflict detection between diffs, `sessionTree`, the tree's cost by unit, the report assembly.
- Runner with the fake provider: a delegate call with two jobs runs both (interleaved scripts), records both workers and the chief's result; a worker's prompt reaches the chief; limits stop a worker; the rebuild check passes for chief and workers.
- **Done-when test** (`test/workers.test.ts`): two workers complete independent parts of a fixture feature in their worktrees, a third is cancelled and its work survives, and the Combined view shows the diff, checks and total cost; accepting both yields a verified combined state.
- UI: delegate cards, nesting, Combined view, Accept/Discard (Playwright).

## Out of Scope

Deeper trees, automatic merges, tree budgets and fallbacks (milestone twelve), remote workers.
