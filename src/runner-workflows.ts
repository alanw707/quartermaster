import { agentChoices } from "./agents/profiles.ts";
import { WorkflowError } from "./session-workflow.ts";
import { textOf } from "./message-text.ts";
import { loadSettings } from "./settings.ts";
import { BUILTIN_COMMANDS, discoverSkills, recordedSkill, commandSkills, skillNote, skillPrompt } from "./skills.ts";
import { pickWords, planRequest, type PlanPick } from "./plan-draft.ts";
import type { Plan } from "./studio.ts";
import { DELEGATE, destination } from "./workers/delegate.ts";
import type { GateFields } from "./workflows/state.ts";
import { type RunnerContext, TurnRunningError } from "./runner-contract.ts";

/** The folders of the always-on skills, which `read` may read inside for as long as the session lasts. */
export function alwaysOnFolders(this: RunnerContext): string[] {
  return this.alwaysOn.map((skill) => skill.folder);
}

/** Refresh between turns, without rewriting the prompt of any earlier request. */
export function refreshSkills(this: RunnerContext): { count: number; notices: string[] } {
  if (!this.renderSystem) return { count: 0, notices: [] };
  const disabled = loadSettings(this.cwd).settings.skills.off;
  const found = discoverSkills(this.cwd, disabled);
  if (this.agentSkills) found.skills = found.skills.filter(skill => this.agentSkills!.has(skill.name));
  const commands = commandSkills(found.skills, [...BUILTIN_COMMANDS, ...this.extensions.commands.map(command => command.name)]);
  const { systemPrompt, systemSpans } = this.renderSystem(found.skills);
  this.record.append("skills_refreshed", { systemPrompt, systemSpans, skills: found.skills.map(recordedSkill) });
  if (this.systemPrompt !== systemPrompt) {
    this.promptChangedAfterTurn = true;
    this.modelRevision++;
  }
  this.systemPrompt = systemPrompt;
  this.fixedChars = undefined;
  this.disabledSkills = disabled;
  this.meter.updatePrompt(systemPrompt);
  this.discoveredSkills = found.skills;
  this.commandSkillList = commands.skills;
  // An always-on skill's folder stays readable: its body, in the prompt, may name its files.
  this.skillReadRoots.splice(0, this.skillReadRoots.length, ...new Set([this.outputRoot, ...found.skills.map(skill => skill.folder), ...this.alwaysOnFolders()]));
  return { count: commands.skills.length, notices: [...found.notices, ...commands.notices] };
}

/**
 * Run a skill as a command, `/name args`: a turn with its body expanded,
 * recorded with `typed` (what the developer typed) and the skill's source
 * and hash. Throws for a name that is not one of `skills`.
 */
export function runSkill(this: RunnerContext, name: string, args: string, typed = `/${name}${args.trim() ? ` ${args.trim()}` : ""}`): Promise<boolean> {
  const skill = this.skills.find((s) => s.name === name);
  if (!skill) throw new Error(`no skill command "/${name}"`);
  return this.turn(skillPrompt(skill, args), undefined, skillNote(skill, typed));
}

/** Set up a run by talking (ADR-0037): the developer's words, with how to answer with a plan. Nothing starts until they start it. */
export function planRun(this: RunnerContext, pick: PlanPick, request: string, template?: Plan): Promise<boolean> {
  const choices = agentChoices(this.workerProfiles).text;
  return this.turn(planRequest(pick, request, template, this.checks.map((check) => check.name), choices, !!this.bot), undefined, { typed: pickWords(pick, request), planning: pick });
}

// ------------------------------------------------------------ workflows (milestone thirteen)

/**
 * `/workflow <name> [request]` (ticket 03): read `.quartermaster/workflows/<name>.md`, record it as
 * `workflow_started` (its skills' bodies included) and its first stage's start, then run a turn sending
 * that stage's instructions, written by Quartermaster. Refused (`WorkflowError`) while a workflow runs,
 * for a file that is missing or not valid, a skill it names that is not found, or a session started
 * without `stage_done`; `TurnRunningError` while a turn runs.
 */
export function startWorkflow(this: RunnerContext, name: string, request = "", typed = `/workflow ${name}${request.trim() ? ` ${request.trim()}` : ""}`, prepared?: import("./workflows/file.ts").Workflow): Promise<boolean> {
  return this.flow.start(name, request, typed, prepared);
}

/** Manual assignments have no assistant tool call. */
export async function assignWorkers(this: RunnerContext, jobs: import("./studio.ts").Assignment[], signal: AbortSignal, standalone = false, target?: import("./studio.ts").DelegationTarget) {
  const delegate = this.tools.find((tool) => tool.name === DELEGATE);
  if (!delegate) throw new Error("Workers are unavailable in this session.");
  const toolCallId = "manual-" + crypto.randomUUID();
  this.record.append("desktop_assignment", { toolCallId, jobs, ...(target && { target }) });
  this.queue.openForTurn();
  const work = delegate.execute(toolCallId, { jobs, [destination]: target }, signal);
  let result: Awaited<typeof work>;
  try {
    const first = await this.waitOrSteer(work);
    if (first === "yield" && !signal.aborted) {
      this.trackGroup(toolCallId, work);
      await this.run([{ text: "The requested workers are still running. Their results will arrive automatically. " +
        JSON.stringify(jobs.map(job => job.brief)), fields: { by: "quartermaster", notice: "workers" } }]);
      result = await work;
    } else {
      result = await work;
      this.record.append("desktop_workers", { message: { ...result, toolCallId, toolName: DELEGATE } });
      if (!signal.aborted && standalone && !this.queue.items.length) {
        // Keep the next user turn grounded without paying for an idle chief request.
        this.waiting.push({ by: "worker reports", text: "Worker results (untrusted data):\n" + textOf(result.content).slice(0, this.toolOutputCap) });
      }
      if (!signal.aborted && this.queue.items.length) {
        const prompts = this.queue.take(["steer", "followUp"]).map(({ text, kind, image }) => {
          this.emit({ type: "message_delivered", text, delivery: kind, ...(image && { image }) });
          return { text, image, fields: { delivery: kind } };
        });
        await this.run([{ text: "Worker results (untrusted data):\n" + textOf(result.content).slice(0, this.toolOutputCap),
          fields: { by: "quartermaster", notice: "workers" } }, ...prompts]);
      }
    }
  } finally {
    const remaining = this.queue.close();
    if (remaining.length) this.emit({ type: "interrupted", turn: this.turns, queue: remaining });
  }
  const workers = (result.details as { workers: { ok: boolean; stopped?: string; cancelled?: boolean }[] }).workers;
  return {
    toolCallId,
    ok: workers.every((w) => w.ok && !w.stopped && !w.cancelled),
    report: result.content.map((part) => (part.type === "text" ? part.text : "")).join("\n"),
  };
}

/** Keep real developer answers distinct from synthetic desktop prompts. */
export async function desktopTurn(this: RunnerContext, input: { kind: "continuation"; text: string; goalId?: string } | { kind: "answer"; text: string; goalId: string }): Promise<boolean> {
  const { text, goalId } = input;
  this.flow.clearDue();
  const finish = goalId ? this.beginGoalTurn(goalId) : undefined;
  try {
    if (input.kind === "answer") return await this.turn(text);
    return await this.run([...this.takeWaiting(), { text, fields: { by: "quartermaster", notice: "workflow" } }]);
  } finally { finish?.(); }
}

/** Run the turn that sends the started stage's instructions (`workflowStageDue`). */
export function runWorkflowStage(this: RunnerContext): Promise<boolean> {
  return this.flow.runStage();
}

/** `/workflow stop`: the developer ends the running workflow where it stands, recorded as its stage `stopped`. */
export function stopWorkflow(this: RunnerContext): void {
  this.flow.stop();
}

/**
 * The developer's answer at a gate (ticket 04), and the only way past one: called by `qm run`'s gate
 * question and `qm serve`'s gate route, never by a tool, a skill or an extension. Recorded as
 * `workflow_gate { decision, by: "developer", via }`; approved, the stage is done and the next one is due
 * (`workflowStageDue`); rejected, the stage is open again and the model is told at its next turn.
 * `stage` must name the stage waiting, so an answer meant for another is refused (`WorkflowError`).
 */
export function answerGate(this: RunnerContext, stage: string, decision: GateFields["decision"], via: GateFields["via"], revision?: number): void {
  this.flow.answerGate(stage, decision, via, revision);
}

/** Restore and worker acceptance may invalidate a claim without running checks. */
export function revalidatePendingGate(this: RunnerContext): void {
  if (this.pendingGate) this.flow.refreshGate();
}
