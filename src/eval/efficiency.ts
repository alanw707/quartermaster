import type { RunFile, Trial } from "./run.ts";
import { TRIAL_OUTCOMES } from "./outcome.ts";

// Except for the two experimental switches, each arm must use the same
// effective settings, not just the overrides printed in the run header.
function fixedSettings(settings: NonNullable<Trial["settings"]>) {
  return JSON.stringify({ ...settings, adaptiveThinking: false, tools: { ...settings.tools, interface: "default" } });
}

const completed = (t: Trial) => t.outcome === "completed" && t.verified === true;
const positive = (n: number) => Number.isFinite(n) && n > 0;

/** Fail closed: an old chief-only run or an unmatched task is not a baseline. */
export function compareEfficiency(before: RunFile, after: RunFile, minimumReduction = 0) {
  if (!Number.isFinite(minimumReduction) || minimumReduction < 0 || minimumReduction > 1) throw new Error("Reduction must be between 0 and 1");
  if (before.provider !== after.provider || before.model !== after.model || before.settings.permissionLevel !== after.settings.permissionLevel ||
      before.settings.trials !== after.settings.trials || before.tasks.length !== after.tasks.length || before.id === after.id) {
    throw new Error("Require two distinct matched runs with the same provider, model, permissions, tasks and repetitions");
  }
  if (before.paid !== after.paid || before.harness.commit !== after.harness.commit || before.harness.version !== after.harness.version) {
    throw new Error("Use the same harness build and billing conditions");
  }
  const regressions: string[] = [];
  let currency: string | undefined;
  const sessions = new Set<string>();
  function measure(run: RunFile) {
    const repetitions = run.settings.trials;
    if (!run.endedAt || !Number.isSafeInteger(repetitions) || repetitions < 3 || !run.tasks.length ||
        new Set(run.tasks.map(t => t.name)).size !== run.tasks.length || run.trials.length !== run.tasks.length * repetitions) {
      throw new Error("Require finished runs with at least three trials per task");
    }
    let cached = 0, spend = 0, output = 0, input = 0, verified = 0, retries = 0, workers = 0, durationMs = 0;
    for (const task of before.tasks) {
      const other = run.tasks.find(t => t.name === task.name);
      const attempts = run.trials.filter(t => t.task === task.name);
      if (!other || other.hash !== task.hash || other.revision !== task.revision || attempts.length !== repetitions ||
          new Set(attempts.map(t => t.trial)).size !== repetitions) throw new Error(`Unmatched task: ${task.name}`);
      for (const t of attempts) {
        const reference = before.trials.find(r => r.task === t.task);
        if (!t.accounting?.revision || t.accounting.revision !== reference?.accounting?.revision || !reference.settings || !t.settings ||
            fixedSettings(t.settings) !== fixedSettings(reference.settings) || t.interventions !== 0) {
          throw new Error(`Unmatched revision, checks, permissions or effort: ${task.name}`);
        }
        const configured = t.settings.checks.list;
        if (t.accounting.models?.length !== 1 || t.accounting.models[0] !== run.provider + "/" + run.model ||
            new Set(configured.map(check => check.name)).size !== configured.length || !t.checks || configured.length !== t.checks.length || !configured.every(check =>
              t.checks!.some(c => c.name === check.name && c.required === check.required))) {
          throw new Error(`Unexpected model or missing checks: ${task.name} trial ${t.trial}`);
        }
        const arm = attempts[0]!.settings;
        if (arm?.adaptiveThinking !== t.settings.adaptiveThinking || arm?.tools.interface !== t.settings.tools.interface) {
          throw new Error("Mixed optimization settings within one task");
        }
        if (t.taskHash !== task.hash || !Number.isSafeInteger(t.trial) || t.trial < 1 || t.trial > repetitions || !TRIAL_OUTCOMES.includes(t.outcome) ||
            !t.accounting?.complete || t.unpriced.length || t.unknownTurns || t.cost.length !== 1 || !positive(t.requests) ||
            (t.outcome === "completed" && (!completed(t) || !t.checks?.some(c => c.required) || t.checks.some(c => c.required && c.outcome !== "pass")))) {
          throw new Error(`Incomplete evidence: ${task.name} trial ${t.trial}`);
        }
        if (typeof t.sessionId !== "string" || !t.sessionId.trim() || sessions.has(t.sessionId)) throw new Error("Missing or duplicate session evidence");
        sessions.add(t.sessionId);
        const cost = t.cost[0]!;
        const parts = [cost.input, cost.output, cost.cacheRead, cost.cacheWrite];
        if (typeof cost.unit !== "string" || !cost.unit.trim() || typeof cost.provider !== "string" || !cost.provider.trim() || cost.provider !== run.provider ||
            !parts.every(n => Number.isFinite(n) && n >= 0) || Math.abs(parts.reduce((a, b) => a + b, 0) - cost.amount) > 1e-10 * Math.max(1, cost.amount)) {
          throw new Error("Missing or inconsistent cost evidence");
        }
        const key = `${cost.provider}/${cost.unit}`;
        currency ??= key;
        if (cost.notional || key !== currency || !Number.isFinite(cost.amount) || cost.amount < 0 ||
            ![t.tokens.input, t.tokens.cacheRead, t.tokens.cacheWrite, t.tokens.output].every(n => Number.isSafeInteger(n) && n >= 0)) {
          throw new Error("Need comparable billed costs and token counts");
        }
        verified += Number(completed(t));
        spend += cost.amount;
        output += t.tokens.output;
        cached += t.tokens.cacheRead;
        input += t.tokens.input + t.tokens.cacheRead + t.tokens.cacheWrite;
        retries += t.accounting.retries;
        workers += t.accounting.workers;
        durationMs += t.durationMs;
      }
    }
    if (!verified) throw new Error("No verified completions");
    return { verified, attempts: run.trials.length, workers, retries, durationMs, input, cached, output, spend,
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
  if (outputReduction <= 0 || outputReduction + Number.EPSILON < minimumReduction) regressions.push("Output reduction below target");
  return { currency, paid: before.paid, baseline, candidate, outputReduction, regressions, pass: regressions.length === 0 };
}
