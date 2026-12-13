# Workflows are files with gates, and a Skill cannot pass a gate

Multi-stage work (spec, build, review) has relied on the model remembering the stages and never skipping a check or an approval. A confident model skips them. Milestone thirteen makes the process explicit, recorded and carried across Handoffs, and gives memory the provenance a developer needs to trust what is recalled.

## Decisions

**Workflows**
- **A workflow is a file**, `.quartermaster/workflows/<name>.md`: its stages in order, each with instructions, checks (milestone nine, ADR-0022) and an optional approval gate. Like the other files the engine reads, it is diffable and committable with the project.
- **Running one** (`/workflow <name>`) records `workflow_stage { name, stage, status, checks, approval }` events. A stage completes only when its checks pass and its gate, if it has one, is approved by the developer.
- **The gate is the developer's**: an app prompt in `qm serve`, a question in the CLI, the answer recorded. Nothing the model writes or calls approves it.
- **A Skill can be a stage's instructions, never a way past a gate.** A Skill supplies instructions; it has no say over the workflow's state.
- **Across Handoffs**: the workflow's state (its current stage, a pending approval) is part of the Handoff and of the task list; `startFromHandoff` restores it, so the new session resumes the stage with the approval still pending.

**Memory provenance** (amending ADR-0015)
- Each memory's frontmatter gains `source` (the sessions it came from), `approved` (the day the developer approved it), `verified` (the last day a check or the developer confirmed it), `files` (the files it is about, each with its hash when last verified), `conflict` and `retired`. The index carries them.
- A memory is **stale** when it was last verified (or approved, or created) more than 30 days ago, or names a file whose hash changed since. `staleMemories` is pure: the index's memories, the files' hashes and the time.
- **Conflicts** are proposed by the retrospective as Improvement Proposals of kind `memory_conflict`: a memory that disagrees with another, or that a session showed wrong. Accepting one flags the memory; nothing is removed automatically.
- `{{memory}}` and Memory Recall mark a memory "unapproved", "may be stale" or "in conflict", and record the marks with it.

## Workflows, as built (tickets 03–05)

- A workflow is `.quartermaster/workflows/<name>.md`: one `## <stage>` per stage, with optional `checks:`, `gate:` and `skill:` lines under its heading. Starting one records the file, with its skills' bodies, in `workflow_started`; the run goes by that record, not by the file as it is now.
- A workflow's state is a pure function of the record (`workflowState`), so a continued session and one started from a Handoff stand at the same stage.
- The model says a stage is done with `stage_done`, which only records the claim; the harness runs the stage's checks when the turn ends (ADR-0022).
- A gate is passed only by the developer's answer, `workflow_gate { decision, by: "developer", via }`, from `qm run`'s question or the app's gate route. A skill can be a stage's instructions but never a way past a gate, and `stage_done` is refused while a gate waits.
- The next stage's instructions are sent by Quartermaster as their own turn once a stage is done or its gate approved.
- A Handoff records `instructionsPending` if the next stage was selected but its instructions have yet to run. The successor sends that instruction once as a workflow turn. A pending approval stays pending.
- The app sends the gate revision with the developer's decision. A claim binds the gate to the recorded file state and the checks it required. A newer failure or a change to the tracked state reopens the stage. The core also revalidates approval when a client submits it.
- `stage_done` is in a new session's fixed tool set only when the folder has workflows (ADR-0006).

## Considered Options

- **Workflows as Skills.** Rejected: a Skill is instructions the model may follow, and a gate must hold whatever the model decides.
- **Gates as a tool the model calls.** Rejected: the model could call it with a yes; only the developer's recorded answer passes a gate.
- **Deleting stale or conflicting memories automatically.** Rejected: a memory is the developer's decision; a flag asks for one.

## Consequences

- A workflow's stages, checks and approvals are in the session record, so a run can be replayed and audited.
- Memories written before milestone thirteen have no `approved` and are recalled marked "unapproved" until the developer approves or verifies them in the Memory view.
- A memory naming files is re-hashed when the developer verifies it; until then a change to one of those files flags it.
