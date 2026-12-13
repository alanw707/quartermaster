import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { addSplit, costWords, type CostSplit } from "./outcome.ts";
import type { RunFile } from "./run.ts";
import type { EvalTask } from "./task.ts";

/**
 * The estimate before a paid evaluation run (milestone nine, ticket 07): from
 * earlier runs of the same tasks (the same `task.json`, by hash). Per task,
 * the latest earlier run on the same provider and model gives the mean cost of
 * a trial; when every task has one, the estimate is their sum times the
 * trials. Otherwise the cost is unknown, and earlier runs on any model give a
 * token count for the tasks they cover.
 */
export type Estimate = {
  /** The estimated cost, one entry per unit; null when unknown. */
  cost: CostSplit[] | null;
  /** Tasks with no earlier priced run on this provider and model. */
  unknown: string[];
  /** Tokens estimated from earlier runs on any model, and how many of the tasks they cover. */
  tokens: { count: number; tasks: number } | null;
};

/** Earlier runs in `runsDir`, newest first; a file that cannot be read is passed over. */
export function earlierRuns(runsDir: string): RunFile[] {
  if (!existsSync(runsDir)) return [];
  const runs: RunFile[] = [];
  for (const id of readdirSync(runsDir).sort().reverse()) {
    const file = join(runsDir, id, "run.json");
    if (!existsSync(file)) continue;
    try {
      runs.push(JSON.parse(readFileSync(file, "utf8")) as RunFile);
    } catch {
      // A run still being written, or broken: no figures from it.
    }
  }
  return runs;
}

const tokenSum = (t: { input: number; output: number; cacheRead: number; cacheWrite: number }) => t.input + t.output + t.cacheRead + t.cacheWrite;

/** The estimate for `trials` trials of each task on `provider` / `model`. Pure but for the runs given. */
export function estimate(runs: readonly RunFile[], tasks: readonly Pick<EvalTask, "name" | "hash">[], provider: string, model: string, trials: number): Estimate {
  const cost: CostSplit[] = [];
  const unknown: string[] = [];
  let tokens = 0;
  let tokenTasks = 0;
  for (const task of tasks) {
    const sameTask = (run: RunFile) => run.trials.filter((t) => t.task === task.name && t.taskHash === task.hash && t.outcome !== "error");
    const priced = runs
      .filter((run) => run.provider === provider && run.model === model)
      .map(sameTask)
      .find((found) => found.length > 0 && found.every((t) => t.unpriced.length === 0));
    if (priced) {
      for (const trial of priced) for (const split of trial.cost) addSplit(cost, scaled(split, trials / priced.length));
    } else {
      unknown.push(task.name);
    }
    const any = runs.map(sameTask).find((found) => found.length > 0);
    if (any) {
      tokens += (any.reduce((sum, t) => sum + tokenSum(t.tokens), 0) / any.length) * trials;
      tokenTasks++;
    }
  }
  return {
    cost: unknown.length === 0 ? cost : null,
    unknown,
    tokens: tokenTasks > 0 ? { count: Math.round(tokens), tasks: tokenTasks } : null,
  };
}

function scaled(split: CostSplit, by: number): CostSplit {
  return {
    ...split,
    amount: split.amount * by,
    input: split.input * by,
    output: split.output * by,
    cacheRead: split.cacheRead * by,
    cacheWrite: split.cacheWrite * by,
  };
}

/** The estimate in words, as the question before a paid run gives it. */
export function estimateWords(found: Estimate, taskCount: number): string {
  if (found.cost) return `estimated cost ${found.cost.length === 0 ? "0" : found.cost.map(costWords).join(" + ")}, from earlier runs of these tasks`;
  const tokens = found.tokens
    ? `; about ${found.tokens.count.toLocaleString("en-US")} tokens from earlier runs of ${found.tokens.tasks} of the ${taskCount} tasks`
    : "";
  return `estimated cost unknown (no earlier priced run on this model of ${found.unknown.join(", ")})${tokens}`;
}
