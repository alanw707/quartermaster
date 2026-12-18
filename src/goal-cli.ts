import type { Session } from "./runner.ts";
import { PlanRun } from "./plan-run.ts";
import { goalBudget, quickGoal, runStatus, type Progress } from "./studio.ts";

/**
 * `qm run --goal "<objective>"`: the objective runs as a goal (a Plan Run, as the app's Goal does) before the
 * prompt is offered: rounds of work, the project checks and a model review, within the token budget
 * (`--goal-tokens`, else the goal default). Progress is said on stderr as it changes; the session carries on
 * at the prompt afterwards, whatever the goal's outcome. Returns the run as it ended, or undefined when it
 * could not start (said why).
 */
export async function runGoal(session: Session, objective: string, tokenLimit?: number): Promise<Progress | undefined> {
  const plan = { ...quickGoal(objective.trim(), false), ...(tokenLimit !== undefined ? { tokenLimit } : {}) };
  let told = "";
  const run = new PlanRun(session, {
    update: (progress) => {
      // Counters alone change often; a line is said when the status or note does.
      const line = `qm: goal: ${runStatus(progress)} · ${progress.note}`;
      if (line === told) return;
      told = line;
      console.error(line);
    },
  });
  try {
    await run.start(plan);
  } catch (error) {
    console.error(`qm: the goal did not start: ${(error as Error).message}`);
    return undefined;
  }
  const ended = run.state!;
  console.error(`qm: goal ${ended.status} after ${ended.used} request${ended.used === 1 ? "" : "s"}, ${ended.tokensUsed ?? 0} of ${goalBudget(ended.plan)} tokens.`);
  return ended;
}

/** `--goal-tokens`: a whole number of tokens above zero, or undefined for the goal default. */
export function goalTokens(text: string | undefined): number | undefined | "invalid" {
  if (text === undefined) return undefined;
  const tokens = Number(text);
  return Number.isSafeInteger(tokens) && tokens > 0 ? tokens : "invalid";
}
