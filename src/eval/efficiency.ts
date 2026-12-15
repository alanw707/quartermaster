import type { RunFile, Trial } from "./run.ts";
import { TRIAL_OUTCOMES } from "./outcome.ts";

const completed = (t: Trial) => t.outcome === "completed" && t.verified === true;
const positive = (n: number) => Number.isFinite(n) && n > 0;

/** Fail closed: an old chief-only run or an unmatched task is not a baseline. */
export function compareEfficiency(before: RunFile, after: RunFile, minimumReduction = 0) {
  if (!Number.isFinite(minimumReduction) || minimumReduction < 0 || minimumReduction > 1) throw new Error("Reduction must be between 0 and 1");
  if (before.provider !== after.provider || before.model !== after.model || before.settings.permissionLevel !== after.settings.permissionLevel ||
      before.settings.trials !== after.settings.trials || before.tasks.length !== after.tasks.length || before.id === after.id) {
    throw new Error("Require two distinct matched runs with the same provider, model, permissions, tasks and repetitions");
  }
  const regressions: string[] = [];
  let currency: string | undefined;
  function measure(run: RunFile) {
    const repetitions = run.settings.trials;
    if (!run.endedAt || !Number.isSafeInteger(repetitions) || repetitions < 3 || !run.tasks.length ||
        new Set(run.tasks.map(t => t.name)).size !== run.tasks.length || run.trials.length !== run.tasks.length * repetitions) {
      throw new Error("Require finished runs with at least three trials per task");
    }
    let spend = 0, output = 0, input = 0, verified = 0, retries = 0, workers = 0, durationMs = 0;
    for (const task of before.tasks) {
      const other = run.tasks.find(t => t.name === task.name);
      const attempts = run.trials.filter(t => t.task === task.name);
      if (!other || other.hash !== task.hash || other.revision !== task.revision || attempts.length !== repetitions ||
          new Set(attempts.map(t => t.trial)).size !== repetitions) throw new Error(`Unmatched task: ${task.name}`);
      for (const t of attempts) {
        if (t.taskHash !== task.hash || !Number.isSafeInteger(t.trial) || t.trial < 1 || t.trial > repetitions || !TRIAL_OUTCOMES.includes(t.outcome) ||
            !t.accounting?.complete || t.unpriced.length || t.unknownTurns || t.cost.length !== 1 || !positive(t.requests) ||
            (t.outcome === "completed" && (!completed(t) || !t.checks?.some(c => c.required && c.outcome === "pass")))) {
          throw new Error(`Incomplete evidence: ${task.name} trial ${t.trial}`);
        }
        const cost = t.cost[0]!;
        const key = `${cost.provider}/${cost.unit}`;
        currency ??= key;
        if (cost.notional || key !== currency || !Number.isFinite(cost.amount) || cost.amount < 0 ||
            ![t.tokens.input, t.tokens.cacheRead, t.tokens.cacheWrite, t.tokens.output].every(n => Number.isSafeInteger(n) && n >= 0)) {
          throw new Error("Need comparable billed costs and token counts");
        }
        verified += Number(completed(t));
        spend += cost.amount;
        output += t.tokens.output;
        input += t.tokens.input + t.tokens.cacheRead + t.tokens.cacheWrite;
        retries += t.accounting.retries;
        workers += t.accounting.workers;
        durationMs += t.durationMs;
      }
    }
    if (!verified) throw new Error("No verified completions");
    return { verified, attempts: run.trials.length, workers, retries, durationMs, input, output, spend,
      outputPerVerified: output / verified, costPerVerified: spend / verified };
  }
  const baseline = measure(before), candidate = measure(after);
  for (const task of before.tasks) {
    const trials = (run: RunFile) => run.trials.filter(t => t.task === task.name);
    const a = trials(before), b = trials(after);
    for (const outcome of TRIAL_OUTCOMES) {
      if (outcome === "completed") continue;
      if (b.filter(t => t.outcome === outcome).length > a.filter(t => t.outcome === outcome).length) regressions.push(`${task.name}: more ${outcome} outcomes`);
    }
  }
  if (!positive(baseline.outputPerVerified) || !positive(baseline.costPerVerified)) throw new Error("No positive baseline");
  if (candidate.costPerVerified >= baseline.costPerVerified) regressions.push("Cost per verified task did not fall");
  const outputReduction = 1 - candidate.outputPerVerified / baseline.outputPerVerified;
  if (outputReduction <= 0 || outputReduction < minimumReduction) regressions.push("Output reduction below target");
  return { currency, baseline, candidate, outputReduction, regressions, pass: regressions.length === 0 };
}
