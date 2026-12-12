import type { LineReader } from "../input.ts";
import { WorkflowError, type Session } from "../runner.ts";
import { discoverWorkflows } from "./file.ts";
import { gateQuestion, isActive, stageWords, stageFields, type PendingGate } from "./state.ts";

/**
 * Workflows in `qm run` (milestone thirteen, tickets 03 and 04): `/workflow`, and the gate asked on the
 * terminal. The gate is answered only here, by a line the developer types at its question: the model's
 * replies, its tools and a skill's text never reach `Session.answerGate`.
 */

/** Ask a gate on the terminal: `[a]pprove · [r]eject · [l]ater`. Undefined for later, or when input ends. */
export async function askGate(gate: PendingGate, input: Pick<LineReader, "next">): Promise<"approved" | "rejected" | undefined> {
  for (;;) {
    process.stdout.write(`\n${gateQuestion(gate)}\nApprove? [a]pprove · [r]eject · [l]ater `);
    const answer = (await input.next())?.trim().toLowerCase();
    if (answer === undefined || answer === "" || answer === "l" || answer === "later") return undefined;
    if (answer === "a" || answer === "approve") return "approved";
    if (answer === "r" || answer === "reject") return "rejected";
  }
}

/**
 * Between turns: a gate waiting is asked, and a stage due is started (its turn run), until neither is
 * left. "Later" leaves the gate pending: it is asked again after the next turn, or with `/workflow`.
 */
export async function workflowSteps(session: Session, input: Pick<LineReader, "next">): Promise<void> {
  while (!session.ended) {
    const gate = session.pendingGate;
    if (gate) {
      const decision = await askGate(gate, input);
      if (decision === undefined) {
        console.error("qm: the gate stays pending; it is asked again after the next turn, or with /workflow.");
        return;
      }
      session.answerGate(gate.stage, decision, "cli");
    } else if (session.workflowStageDue) {
      await session.runWorkflowStage();
    } else return;
  }
}

/**
 * `/workflow` (its text after the command as `argument`): alone, the workflows in the folder and where the
 * running one stands; `stop`, stop the running one; `<name> [request]`, start one (its first stage's turn runs).
 */
export async function workflowCommand(session: Session, argument: string, typed: string): Promise<void> {
  try {
    if (argument === "") {
      console.error(workflowStatus(session.runsOn.cwd, session.workflowNow));
      return;
    }
    if (argument === "stop") {
      session.stopWorkflow();
      return;
    }
    const [, name = "", request = ""] = /^(\S+)\s*([\s\S]*)$/.exec(argument) ?? [];
    await session.startWorkflow(name, request, typed);
  } catch (error) {
    if (!(error instanceof WorkflowError)) throw error;
    console.error(`qm: ${error.message}.`);
  }
}

/** The workflows in a session's folder and where the running one stands, as `/workflow` says it. */
export function workflowStatus(cwd: string, state: Session["workflowNow"]): string {
  const { workflows, notices } = discoverWorkflows(cwd);
  const lines = [workflows.length > 0 ? `qm: workflows: ${workflows.map((each) => each.name).join(", ")} (/workflow <name> to start one).` : "qm: no workflows in .quartermaster/workflows."];
  for (const notice of notices) lines.push(`qm: ${notice}`);
  if (isActive(state)) lines.push(`qm: running: ${stageWords(stageFields(state.definition, state.stage, state.status, state.checks ? { checks: state.checks } : {}))}.`);
  return lines.join("\n");
}
