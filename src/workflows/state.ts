import type { SessionEvent } from "../record.ts";
import type { Stage, Workflow } from "./file.ts";

/**
 * A running workflow's state (milestone thirteen, tickets 03 to 05): a pure
 * function of the record's events, so a continued session, and a session
 * started from a Handoff, have the same state its record says.
 *
 * Events, recorded and never sent (they are not messages):
 *
 *   workflow_started { name, definition }                   `/workflow <name>`: the file as read, its
 *                                                           skills' bodies included, so the rest runs on it
 *   workflow_stage   { name, stage, index, status, checks?, approval?, summary?, reopened? }
 *   workflow_gate    { name, stage, index, decision, by: "developer", via }
 *
 * A stage's statuses, in order: `started` (its instructions were sent), `claimed` (the model called
 * `stage_done`), then after its checks `checks_failed` (back to work), `awaiting_approval` (its gate:
 * `approval: "pending"`) or `done` (`approval: "approved"` or `"none"`). A gate the developer rejects
 * starts the stage again (`started`, `reopened: true`). `stopped`: the developer stopped the workflow.
 * The workflow is finished when its last stage is done, or it was stopped.
 *
 * A session started from a Handoff carries the state in its `started_from.workflow` (`CarriedWorkflow`).
 */

/** A stage as the record keeps it: with the body of the skill it names, as it was read when the workflow started. */
export type RecordedStage = Stage & { skillBody?: string; skillSource?: string; skillHash?: string };

/** A workflow as `workflow_started` records it: what the rest of the run goes by, whatever happens to the file. */
export type WorkflowDefinition = Omit<Workflow, "stages"> & { stages: RecordedStage[] };

export const STAGE_STATUSES = ["started", "claimed", "checks_failed", "awaiting_approval", "done", "stopped"] as const;
export type StageStatus = (typeof STAGE_STATUSES)[number];

/** A stage check's outcome when the stage was judged (`CheckOutcome`, or `unknown` for a name the config does not have). */
export type StageCheck = { name: string; outcome: string };

export type WorkflowState = {
  definition: WorkflowDefinition;
  /** The current stage, from 0. */
  stage: number;
  status: StageStatus;
  /** Its checks as last judged. */
  checks?: StageCheck[];
  /** The last stage is done, or the developer stopped it. */
  finished: boolean;
};

/** The workflow state a Handoff carries (ticket 05), in the `handoff` event and the new session's `started_from`. */
export type CarriedWorkflow = { instructionsPending?: true; definition: WorkflowDefinition; stage: number; status: StageStatus; checks?: StageCheck[] };

/** A `workflow_stage` event's fields. */
export type StageFields = {
  revision?: number;
  fileState?: string;
  name: string;
  stage: string;
  index: number;
  status: StageStatus;
  checks?: StageCheck[];
  approval?: "pending" | "approved" | "none";
  summary?: string;
  reopened?: true;
};

/** A `workflow_gate` event's fields: only the developer's answer records one. */
export type GateFields = { name: string; stage: string; index: number; decision: "approved" | "rejected"; by: "developer"; via: "app" | "cli" };

/** A gate waiting for the developer, as clients show it. */
export type PendingGate = { revision?: number; name: string; stage: string; index: number; of: number; checks?: StageCheck[]; next?: string };

const isStatus = (value: unknown): value is StageStatus => typeof value === "string" && (STAGE_STATUSES as readonly string[]).includes(value);

function isDefinition(value: unknown): value is WorkflowDefinition {
  const definition = value as WorkflowDefinition | undefined;
  return typeof definition?.name === "string" && Array.isArray(definition.stages) && definition.stages.length > 0;
}

/** The state after one event; events that are not the workflow's leave it as it was. */
export function applyWorkflowEvent(state: WorkflowState | undefined, event: Pick<SessionEvent, "type"> & Record<string, unknown>): WorkflowState | undefined {
  if (event.type === "started_from") {
    const carried = event.workflow as CarriedWorkflow | undefined;
    if (!carried || !isDefinition(carried.definition) || !isStatus(carried.status) || typeof carried.stage !== "number") return state;
    return { definition: carried.definition, stage: carried.stage, status: carried.status, ...(carried.checks ? { checks: carried.checks } : {}), finished: false };
  }
  if (event.type === "workflow_started") {
    if (!isDefinition(event.definition)) return state;
    return { definition: event.definition, stage: 0, status: "started", finished: false };
  }
  if (event.type === "workflow_stage" && state && !state.finished && isStatus(event.status) && typeof event.index === "number") {
    const index = event.index;
    const status = event.status;
    const last = index === state.definition.stages.length - 1;
    const checks = Array.isArray(event.checks) ? (event.checks as StageCheck[]) : undefined;
    return { definition: state.definition, stage: index, status, ...(checks ? { checks } : {}), finished: status === "stopped" || (status === "done" && last) };
  }
  return state;
}

/** The workflow a record's events leave, if any: undefined when none was started (or carried). */
export function workflowState(events: readonly SessionEvent[]): WorkflowState | undefined {
  let state: WorkflowState | undefined;
  for (const event of events) state = applyWorkflowEvent(state, event);
  return state;
}

/** A workflow still running: started and not finished. */
export const isActive = (state: WorkflowState | undefined): state is WorkflowState => state !== undefined && !state.finished;

/** The gate waiting for the developer, if any. */
export function pendingGate(state: WorkflowState | undefined): PendingGate | undefined {
  if (!isActive(state) || state.status !== "awaiting_approval") return undefined;
  const { definition, stage } = state;
  const next = definition.stages[stage + 1]?.name;
  return {
    name: definition.name,
    stage: definition.stages[stage]!.name,
    index: stage,
    of: definition.stages.length,
    ...(state.checks ? { checks: state.checks } : {}),
    ...(next !== undefined ? { next } : {}),
  };
}

/** The fields of a `workflow_stage` for a stage of `definition`. */
export function stageFields(definition: WorkflowDefinition, index: number, status: StageStatus, more: Partial<StageFields> = {}): StageFields {
  return { name: definition.name, stage: definition.stages[index]!.name, index, status, ...more };
}

/** The check names a stage waits on, given the names the project's config has. */
export function stageCheckNames(stage: Stage, configured: readonly string[]): string[] {
  return stage.checks === "all" ? [...configured] : stage.checks;
}

/** A stage check passes as a required check does for **Verified**: `pass`, or a known failure. */
const passes = (check: StageCheck) => check.outcome === "pass" || check.outcome === "fail-known";

/**
 * What a claimed stage comes to once its checks are judged: the events to record, in order. Its checks
 * failing send it back to work; passing, it waits at its gate, or is done and the next stage starts.
 */
export function settleStage(state: WorkflowState, checks: StageCheck[]): StageFields[] {
  const { definition, stage } = state;
  const withChecks = checks.length > 0 ? { checks } : {};
  if (!checks.every(passes)) return [stageFields(definition, stage, "checks_failed", withChecks)];
  if (definition.stages[stage]!.gate) return [stageFields(definition, stage, "awaiting_approval", { ...withChecks, approval: "pending" })];
  return [stageFields(definition, stage, "done", { ...withChecks, approval: "none" }), ...nextStage(definition, stage)];
}

/** The developer's answer at a gate: the events after the `workflow_gate`, in order. */
export function answerGate(state: WorkflowState, decision: GateFields["decision"]): StageFields[] {
  const { definition, stage } = state;
  if (decision === "rejected") return [stageFields(definition, stage, "started", { reopened: true })];
  return [stageFields(definition, stage, "done", { approval: "approved" }), ...nextStage(definition, stage)];
}

/** The next stage's start, when there is one. */
function nextStage(definition: WorkflowDefinition, stage: number): StageFields[] {
  return stage + 1 < definition.stages.length ? [stageFields(definition, stage + 1, "started")] : [];
}

/** The state a Handoff carries; undefined when no workflow is running. */
export function carried(state: WorkflowState | undefined): CarriedWorkflow | undefined {
  if (!isActive(state)) return undefined;
  return { definition: state.definition, stage: state.stage, status: state.status, ...(state.checks ? { checks: state.checks } : {}) };
}

// ------------------------------------------------------------ words

const quoted = (text: string) => `"${text}"`;
const checkList = (checks: readonly StageCheck[]) => checks.map((check) => `${check.name} ${check.outcome}`).join(", ");

/**
 * The message that starts a stage, sent to the model by Quartermaster: the workflow's preamble (first
 * stage only), the skill's body, the stage's instructions, then what ends the stage and what the developer
 * decides. `request`: what the developer typed after `/workflow <name>`, for the first stage.
 */
export function stageMessage(definition: WorkflowDefinition, index: number, request = ""): string {
  const stage = definition.stages[index]!;
  const parts = [`Workflow ${quoted(definition.name)}, stage ${index + 1} of ${definition.stages.length}: ${stage.name}.`];
  if (index === 0 && definition.preamble) parts.push(definition.preamble);
  if (stage.skillBody) parts.push(stage.skillBody);
  if (stage.instructions) parts.push(stage.instructions);
  const checks = stage.checks === "all" ? "every check the project names" : stage.checks.join(", ");
  const after = [
    `When this stage is done, call stage_done and end your turn.`,
    checks ? `Quartermaster then runs its checks (${checks}); the stage is done only when they pass.` : "",
    stage.gate ? "Then it waits at a gate for the developer's approval: only the developer can approve it, and nothing you call or write can." : "",
  ].filter(Boolean);
  parts.push(after.join(" "));
  if (index === 0 && request.trim()) parts.push(`User request: ${request.trim()}`);
  return parts.join("\n\n");
}

/** A `workflow_stage` in one line, as the command line says it and the Exchange shows it. */
export function stageWords(fields: Pick<StageFields, "name" | "stage" | "status" | "checks" | "approval" | "reopened">): string {
  const at = `workflow ${quoted(fields.name)}: stage ${quoted(fields.stage)}`;
  const checks = fields.checks && fields.checks.length > 0 ? ` (${checkList(fields.checks)})` : "";
  switch (fields.status) {
    case "started":
      return fields.reopened ? `${at} reopened: the developer did not approve it` : `${at} started`;
    case "claimed":
      return `${at} claimed done; its checks run when the turn ends`;
    case "checks_failed":
      return `${at}: its checks did not pass${checks}; not done`;
    case "awaiting_approval":
      return `${at} waits for the developer's approval${checks}`;
    case "done":
      return `${at} done${fields.approval === "approved" ? ", approved by the developer" : ""}${checks}`;
    case "stopped":
      return `workflow ${quoted(fields.name)} stopped by the developer at stage ${quoted(fields.stage)}`;
  }
}

/** A `workflow_gate` in one line. */
export function gateWords(fields: Pick<GateFields, "name" | "stage" | "decision" | "via">): string {
  return `workflow ${quoted(fields.name)}: the developer ${fields.decision} stage ${quoted(fields.stage)} (${fields.via === "app" ? "in the app" : "on the command line"})`;
}

/** The gate's question, as the command line asks it and the app's prompt heads it. */
export function gateQuestion(gate: PendingGate): string {
  const checks = gate.checks && gate.checks.length > 0 ? ` Its checks: ${checkList(gate.checks)}.` : "";
  const next = gate.next !== undefined ? ` Approving starts stage ${quoted(gate.next)}.` : " It is the last stage.";
  return `Workflow ${quoted(gate.name)}: stage ${quoted(gate.stage)} (${gate.index + 1} of ${gate.of}) is done and waits for your approval.${checks}${next}`;
}

/** What the model is told at its next turn when its stage did not come through (Quartermaster's notice). */
export function stageNotice(fields: StageFields): string | undefined {
  if (fields.status === "checks_failed") {
    return `Stage ${quoted(fields.stage)} of workflow ${quoted(fields.name)} is not done: its checks did not pass (${checkList(fields.checks ?? [])}). Fix them, then call stage_done again.`;
  }
  if (fields.status === "started" && fields.reopened) {
    return `The developer did not approve stage ${quoted(fields.stage)} of workflow ${quoted(fields.name)}: it is open again. Do what they ask, then call stage_done again.`;
  }
  return undefined;
}

/** The Handoff's Workflow section (ticket 05): where the workflow stands, the gate pending included. */
export function workflowHandoffSection(state: CarriedWorkflow): string {
  const { definition, stage, status } = state;
  const lines = definition.stages.map((each, i) => {
    const where = i < stage ? "done" : i > stage ? "pending" : status === "awaiting_approval" ? "done, waiting for the developer's approval (gate)" : "in progress";
    return `- ${each.name}: ${where}`;
  });
  return [`## Workflow`, `Workflow ${quoted(definition.name)} (${definition.source}), stage ${stage + 1} of ${definition.stages.length}:`, ...lines].join("\n");
}

/** The workflow's stages as task-list items (ticket 05), for the task list a Handoff carries. */
export function workflowTasks(state: CarriedWorkflow): { content: string; status: "pending" | "in_progress" | "done" }[] {
  return state.definition.stages.map((each, i) => ({
    content: `Workflow ${state.definition.name}: ${each.name}${i === state.stage && state.status === "awaiting_approval" ? " (waiting for the developer's approval)" : ""}`,
    status: i < state.stage ? "done" : i === state.stage ? "in_progress" : "pending",
  }));
}
