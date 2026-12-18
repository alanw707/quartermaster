/**
 * The workflow a session runs (milestone thirteen; ADR-0027): started from a file, its stages claimed done by the
 * model's `stage_done`, judged by their checks at the end of the claiming turn, and passed at a gate only by the
 * developer. Its state is what its record says: replayed from a continued session's record, kept by applying
 * each `workflow_started` and `workflow_stage` as it is appended.
 */
import { discoverWorkflows, type Workflow } from "./workflows/file.ts";
import {
  answerGate as gateEvents,
  applyWorkflowEvent,
  isActive,
  pendingGate,
  settleStage,
  stageCheckNames,
  stageFields,
  stageMessage,
  stageNotice,
  type CarriedWorkflow,
  type GateFields,
  type PendingGate,
  type RecordedStage,
  type StageFields,
  type WorkflowState,
} from "./workflows/state.ts";
import { discoverSkills } from "./skills.ts";
import type { Verdict } from "./checks/verdict.ts";
import type { RunnerEvent } from "./events.ts";
import type { SessionEvent, SessionRecord } from "./record.ts";
import type { HandoffStart, BriefStart } from "./session-options.ts";

/** A workflow command that cannot be done (milestone thirteen): no such workflow, one already running, no gate waiting. Nothing was recorded. */
export class WorkflowError extends Error {}

/** What the workflow uses of its session. */
export type WorkflowContext = {
  record: SessionRecord;
  emit(event: RunnerEvent): void;
  cwd: string;
  chatOnly: boolean;
  ended(): boolean;
  /** Whether a turn or checks are running: the workflow's commands wait for them. */
  busy(): boolean;
  /** Whether the session's tool set has `stage_done`, fixed at its start (ADR-0006). */
  hasStageDone(): boolean;
  /** The skills `skills.off` turns off, for a stage that names one. */
  disabledSkills(): string[];
  /** The names of the session's checks. */
  checkNames(): string[];
  verdict(): Verdict;
  /** The record's events as the check ledger keeps them. */
  events(): readonly SessionEvent[];
  runChecks(options: { names: readonly string[]; afterTurn: true }): Promise<Verdict>;
  /** A turn sending `prompt`, after the messages extensions left for it. */
  sendTurn(prompt: { text: string; fields: Record<string, unknown> }): Promise<boolean>;
};

export class SessionWorkflow {
  /** The workflow this session runs, as its record says; undefined when none was started or carried. */
  private workflow: WorkflowState | undefined;
  /** A stage has started whose instructions wait to be sent: the client runs `runWorkflowStage` (ticket 03). */
  private stageDue = false;
  private gateRevision = 0;
  private gateState?: string;
  /** What the model is told at its next turn about its stage (checks failed, gate rejected), oldest first. */
  private readonly notices: string[] = [];

  /** The workflow its record says: a continued session's (`earlier`), or the one a new session's Handoff carries (`from`). */
  constructor(
    private readonly ctx: WorkflowContext,
    earlier: readonly SessionEvent[] | undefined,
    from: HandoffStart | BriefStart | undefined,
    private readonly refuse: (message: string) => Error,
  ) {
    for (const event of earlier ?? []) {
      this.workflow = applyWorkflowEvent(this.workflow, event);
      if (event.type === "started_from") this.stageDue = !!(event.workflow as CarriedWorkflow | undefined)?.instructionsPending;
      if (event.type === "workflow_stage") {
        this.stageDue = event.status === "started" && !event.reopened;
        if (event.approval === "pending") {
          this.gateRevision++;
          if (typeof event.fileState === "string") this.gateState = event.fileState;
        }
      }
      if (event.type === "user_message" && event.notice === "workflow" && event.workflow) this.stageDue = false;
    }
    if (!earlier && from?.kind === undefined && from?.workflow) {
      this.workflow = applyWorkflowEvent(undefined, { type: "started_from", workflow: from.workflow });
      this.stageDue = !!from.workflow.instructionsPending;
    }
  }

  /** The workflow this session runs, as its record says. */
  get now(): WorkflowState | undefined {
    return this.workflow;
  }

  /** The gate waiting for the developer's answer (ticket 04), if any. */
  get pendingGate(): PendingGate | undefined {
    const gate = pendingGate(this.workflow);
    return gate && this.gateRevision ? { ...gate, revision: this.gateRevision } : gate;
  }

  /** A stage has started and its instructions wait to be sent. */
  get stageWaiting(): boolean {
    return this.stageDue && isActive(this.workflow) && this.workflow.status === "started" && !this.ctx.ended();
  }

  /** A desktop turn takes the stage's place: its instructions no longer wait. */
  clearDue(): void {
    this.stageDue = false;
  }

  /** The notices the model is told at its next turn, taken. */
  takeNotices(): string[] {
    return this.notices.splice(0);
  }

  /** See `Session.startWorkflow`. */
  start(name: string, request: string, typed: string, prepared?: Workflow): Promise<boolean> {
    const { ctx } = this;
    if (ctx.ended()) throw new Error("the session has ended");
    if (ctx.busy()) throw this.refuse("a turn or checks are running; start the workflow once they have ended");
    if (isActive(this.workflow)) {
      const { definition, stage } = this.workflow;
      throw new WorkflowError(`the workflow "${definition.name}" is running (stage "${definition.stages[stage]!.name}"); stop it first with /workflow stop`);
    }
    if (!ctx.hasStageDone()) {
      throw new WorkflowError("this session started without the stage_done tool (its folder had no workflows then): start a new session to run a workflow");
    }
    if (ctx.chatOnly) throw new Error("Start a project session to use workflows.");
    const found = discoverWorkflows(ctx.cwd);
    const workflow = prepared ?? found.workflows.find((each) => each.name === name);
    if (!workflow) {
      const skipped = found.notices.find((notice) => notice.includes(`${name}.md`));
      const offered = found.workflows.map((each) => each.name).join(", ");
      throw new WorkflowError(skipped?.replace(/^warning: /, "") ?? `no workflow "${name}" in .quartermaster/workflows${offered ? `: there are ${offered}` : ""}`);
    }
    // A skill a stage names is read now, and its body recorded: the rest of the run goes by it (ADR-0012).
    const skills = workflow.stages.some(stage => stage.skill) ? discoverSkills(ctx.cwd, ctx.disabledSkills()).skills : [];
    const stages: RecordedStage[] = workflow.stages.map((stage) => {
      if (!stage.skill) return stage;
      const skill = skills.find((each) => each.name === stage.skill);
      if (!skill) throw new WorkflowError(`the workflow "${name}"'s stage "${stage.name}" names the skill "${stage.skill}", which is not found`);
      return { ...stage, skillBody: skill.body, skillSource: skill.path, skillHash: skill.hash };
    });
    const definition = { ...workflow, stages };
    this.recordWorkflow("workflow_started", { name, definition });
    this.recordStage(stageFields(definition, 0, "started"));
    if (prepared) {
      this.stageDue = true;
      return Promise.resolve(true);
    }
    return this.sendStage(request, typed);
  }

  /** See `Session.runWorkflowStage`. */
  runStage(): Promise<boolean> {
    if (this.ctx.busy()) throw this.refuse("a turn or checks are running; the stage starts once they have ended");
    if (!this.stageWaiting) throw new WorkflowError("no workflow stage waits to start");
    return this.sendStage();
  }

  /** The stage's instructions as a turn, recorded `by: "quartermaster"`, `notice: "workflow"`. */
  private sendStage(request = "", typed?: string): Promise<boolean> {
    const state = this.workflow!;
    this.stageDue = false;
    const text = stageMessage(state.definition, state.stage, request);
    const workflow = { name: state.definition.name, stage: state.definition.stages[state.stage]!.name };
    return this.ctx.sendTurn({ text, fields: { by: "quartermaster", notice: "workflow", workflow, ...(typed ? { typed } : {}) } });
  }

  /** See `Session.stopWorkflow`. */
  stop(): void {
    if (this.ctx.busy()) throw this.refuse("a turn or checks are running; stop the workflow once they have ended");
    if (!isActive(this.workflow)) throw new WorkflowError("no workflow is running");
    this.recordStage(stageFields(this.workflow.definition, this.workflow.stage, "stopped"));
  }

  /** See `Session.answerGate`. */
  answerGate(stage: string, decision: GateFields["decision"], via: GateFields["via"], revision?: number): void {
    const { ctx } = this;
    if (ctx.ended()) throw new Error("the session has ended");
    if (ctx.busy()) throw this.refuse("a turn or checks are running; answer the gate once they have ended");
    const gate = pendingGate(this.workflow);
    if (!gate) throw new WorkflowError("no gate waits for an answer");
    if (gate.stage !== stage) throw new WorkflowError(`the gate waiting is stage "${gate.stage}"'s, not "${stage}"'s`);
    if (revision !== undefined && revision !== this.gateRevision) throw new WorkflowError("This approval belongs to an earlier claim.");
    if (decision === "approved" && !this.refreshGate()) throw new WorkflowError("The stage checks no longer pass. Claim the stage again after fixing them.");
    const fields: GateFields = { name: gate.name, stage: gate.stage, index: gate.index, decision, by: "developer", via };
    ctx.record.append("workflow_gate", fields);
    ctx.emit({ type: "workflow_gate", ...fields });
    const next = gateEvents(this.workflow!, decision);
    for (const each of next) this.recordStage(each);
    this.stageDue = decision === "approved" && next.some((each) => each.status === "started");
  }

  /** `stage_done`'s claim (ticket 03): recorded, or refused with what the model is told. */
  claim(summary: string): string {
    const state = this.workflow;
    if (!isActive(state)) throw new Error("No workflow is running: there is no stage to call done.");
    const stage = state.definition.stages[state.stage]!;
    if (this.stageWaiting) throw new Error("Wait for the stage instructions before calling stage_done.");
    if (state.status === "awaiting_approval") {
      throw new Error(`Stage "${stage.name}" waits at its gate for the developer's approval. Only the developer can approve it: nothing you call or write passes it. End your turn and wait for them.`);
    }
    if (state.status === "claimed") return `Stage "${stage.name}" is already claimed done; its checks run when this turn ends.`;
    this.recordStage(stageFields(state.definition, state.stage, "claimed", summary.trim() ? { summary: summary.trim() } : {}));
    const names = stageCheckNames(stage, this.ctx.checkNames());
    const checks = names.length > 0 ? ` Quartermaster runs its checks (${names.join(", ")}) when this turn ends.` : "";
    const gate = stage.gate ? " Then the developer is asked to approve it." : "";
    return `Stage "${stage.name}" claimed done.${checks}${gate} End your turn now.`;
  }

  /**
   * A claimed stage judged (ticket 03), at the end of the turn that claimed it: its checks not run on the
   * files as they are now are run (as `/verify` runs them, each asked about as a shell call); then it waits at
   * its gate, is done (the next stage due), or goes back to work, the model told at its next turn.
   */
  async settleClaim(): Promise<void> {
    const { ctx } = this;
    const state = this.workflow!;
    const configured = ctx.checkNames();
    const names = stageCheckNames(state.definition.stages[state.stage]!, configured);
    // Run on the files as they are at the claim: a check already run since (auto-verify, after this turn) is not run again.
    // The others run even when the verdict thinks them fresh, as a change outside git may be unseen.
    const events = ctx.events();
    const claimedAt = events.findLast((event) => event.type === "workflow_stage" && event.status === "claimed")?.seq ?? -1;
    const ranSince = new Set(events.filter((event) => event.type === "check_run" && event.seq > claimedAt).map((event) => String(event.name)));
    const due = names.filter((name) => configured.includes(name) && !ranSince.has(name));
    if (due.length > 0) await ctx.runChecks({ names: due, afterTurn: true });
    const found = ctx.verdict();
    const results = names.map((name) => ({ name, outcome: found.checks.find((check) => check.name === name)?.outcome ?? "unknown" }));
    const next = settleStage(state, results);
    for (const each of next) this.recordStage(each);
    this.stageDue = next.some((each) => each.status === "started");
  }

  /** Re-evaluate the claim on the current files. Removing a required check
   * cannot turn a pending approval into permission to skip that check. */
  refreshGate(found?: Verdict): boolean {
    const gate = this.pendingGate;
    if (!gate) return true;
    const state = this.workflow!;
    const names = new Set([
      ...stageCheckNames(state.definition.stages[state.stage]!, this.ctx.checkNames()),
      ...(gate.checks ?? []).map(check => check.name),
    ]);
    const current = found ?? this.ctx.verdict();
    const changed = this.gateState !== undefined && this.gateState !== current.fileState;
    const results = [...names].map(name => ({ name, outcome: current.checks.find(check => check.name === name)?.outcome ?? "unknown" }));
    if (changed) results.push({ name: "Files since the claim", outcome: "stale" });
    const [next] = settleStage(state, results);
    if (next?.status !== "checks_failed") return true;
    this.recordStage(next);
    return false;
  }

  /** A `workflow_stage` recorded, applied and told; one the model must hear of is told at its next turn. */
  private recordStage(fields: StageFields): void {
    if (fields.approval === "pending") {
      this.gateState = this.ctx.verdict().fileState;
      fields = { ...fields, revision: ++this.gateRevision, fileState: this.gateState };
    }
    this.recordWorkflow("workflow_stage", fields);
    this.ctx.emit({ type: "workflow_stage", ...fields });
    const notice = stageNotice(fields);
    if (notice) this.notices.push(notice);
  }

  private recordWorkflow(type: "workflow_started" | "workflow_stage", fields: Record<string, unknown>): void {
    const event = this.ctx.record.append(type, fields);
    this.workflow = applyWorkflowEvent(this.workflow, event);
  }
}
