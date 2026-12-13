# 04: Approval gates

**What to build:** The gate prompt in app and CLI, recorded; a Skill or the model cannot pass it.

**Blocked by:** 03

**Covers stories:** 4

**Status:** done (2026-12-11): the gate asked by `qm run` (src/workflows/cli.ts) and in the app (ui/components/workflow-gate.tsx, `POST /api/sessions/:id/workflow/gate`), recorded as `workflow_gate { decision, by: "developer", via }`; `stage_done` refused while a gate waits; test/workflow-gates.test.ts, test/ui-workflow-gate.test.ts
