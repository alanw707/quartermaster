# Milestone thirteen, Project memory and reusable workflows: grilling

Started 2026-12-12 from the roadmap section. Every question was answered with its default (the recommendation), at the developer's request.

## Facts found

- Memory is one markdown file per memory with a derived SQLite index; recall and search are recorded (ADR-0015).
- Skills supply instructions and are also commands (milestone five).
- The task list crosses Handoffs; Handoffs carry working state (ADR-0002).

## Questions (answered: all defaults)

1. **What a memory gains.** Default: Front matter fields `source` (session ids), `approved` (by the developer, with date) and `verified` (last date a check or the developer confirmed it). Unapproved memories are recalled marked "unapproved".
2. **Stale or conflicting decisions.** Default: A memory whose `verified` is older than 30 days, or that names a file changed since, is flagged stale in the Memory view and in recall. Two memories on the same topic with contradicting statements (found by the retrospective, model-assisted, its finding recorded) are flagged as a conflict for the developer to resolve; nothing is deleted automatically.
3. **Workflows.** Default: A workflow is a file `.quartermaster/workflows/<name>.md` with stages, each with instructions, checks (milestone nine) and an optional approval gate. Running one (`/workflow <name>`) records `workflow_stage` events; a stage completes only when its checks pass and its gate (if any) is approved by the developer. A Skill can be a stage's instructions, never a way past a gate.
4. **Across Handoffs.** Default: The workflow's state (current stage, pending approval) is part of the Handoff and of the task list; a session started from the Handoff resumes the stage with the approval still pending.
5. **Correcting a decision.** Default: The Memory view shows each memory's sources (linked sessions), approval and verification; edit, re-verify or retire it; retiring keeps the file with `retired: true`.
