# Milestone ten grilling: Chief and workers

Started 2026-12-12 from the roadmap section of the same name. Every question was answered with its default, at the developer's request.

## Facts found

- The runner runs tool calls one at a time (`toolExecution: "sequential"`), so each call's events sit together in the record.
- A Handoff (ADR-0002) is a document a new session starts from, linked by `started_from`; sessions linked by Handoffs form a chain, not a tree.
- Milestone eight gives worktrees per session, checkpoints and restore; milestone nine gives checks and a verdict tied to a file state.
- GLOSSARY already defines Chief, Worker and Session Tree.

## Round 1: delegating (answered: all defaults)

1. **How a chief delegates.** Options: a slash command; a tool the model calls.
   - **Default: a resident tool, `delegate`**, sent in full (not behind the lookup), only in a session whose settings turn it on (`workers.enabled`, default on). One call takes `jobs: { brief, model?, access: "read" | "write", files?, timeLimitMinutes?, tokenLimit? }[]` (1–4 jobs) and returns when every job has reported. Jobs in one call run at the same time; the runner stays sequential across calls, so the record stays ordered.
2. **The brief.** The chief's model writes it as the call's argument, in the Handoff's shape (objective, acceptance criteria, dependencies, files in scope, limits): the tool's description says so, and `prompts/WORKER.md` (a prompt file, ADR-0012) frames it for the worker. The worker's record starts like a Handoff session: `started_from { kind: "brief", chief, toolCallId, job }`, the brief as its first user message.
3. **Depth.** A worker cannot delegate (`delegate` is left out of its tool set). One level for this milestone.
4. **Models.** `model` is `provider/model` among the logged-in providers; default the chief's. Workers on other providers each keep their own unit and price table (ADR-0008); the tree reports each unit apart.
5. **Tools and permissions.** A worker's tool set is the chief's minus `delegate`, fixed at its start (ADR-0006); `access: "read"` removes write, edit and shell-with-writes by running it at the read-only level. A worker inherits the chief's permission level; its prompts appear in the chief's tab, labelled with the worker, and in `qm run` on the same terminal.
6. **Where a writing worker works.** In its own worktree on branch `qm/<worker id>` from the chief's current HEAD (milestone eight). Read-only workers share the chief's folder.
7. **Limits.** `timeLimitMinutes` (default 30) and `tokenLimit` (default none) stop a worker at the next turn boundary; it then reports what it has, marked `stopped: "time" | "tokens"`. A worker reaching the Handoff threshold reports instead of handing off.

## Round 2: the report and integration (answered: all defaults)

8. **The report.** A worker ends when its loop stops: its last reply is the report, and the harness appends evidence it gathered itself: the diff of its worktree against its start (milestone eight), its verdict (milestone nine) and the reply's "open questions" section if present. The chief's `tool_result` is that report, under the output cap (milestone seven previews it if large); the full report stays in the worker's record.
9. **Integration.** The chief never merges by itself. The app shows a Combined view: each worker's diff, verdict and cost, conflicts between workers' diffs (same file and overlapping hunks) highlighted. "Accept" applies a worker's diff to the chief's folder (milestone eight's patching, so a conflict stops visibly), then the chief's checks run on the combined state. Nothing is applied without the developer's click.
10. **Cancelling.** A running worker can be cancelled from its card or the tree; its worktree and record stay, its report says cancelled, and its work can still be accepted later or discarded.

## Round 3: seeing the tree (answered: all defaults)

11. **The Exchange.** A `delegate` call shows one card per job: worker id, model, status, time, tokens, cost; opened, the brief and the report; a link opens the worker's own session (read-only view, or live while it runs) and its Inspector.
12. **The sidebar.** Workers nest under their chief. Cost is per session and per Session Tree (`qm cost --tree`, the Usage tab's tree total), each unit apart.
13. **Verifiable.** Every worker request is recorded in the worker's own record and passes the rebuild check (ADR-0003); the chief's `tool_result` equals what the worker reported (checked).

## Not in this milestone

Deeper trees; automatic merging; budgets across the tree (milestone twelve); workers on other machines.
