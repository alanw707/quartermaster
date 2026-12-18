import { readFileSync } from "node:fs";
import { join } from "node:path";
import { costOf, loadPriceTable, priceFor } from "./cost.ts";
import type { RunFile } from "./eval/types.ts";
import { loggedIn, parseModelSpec, specText, type AutoCandidate, type ModelSpec, type Objective } from "./model-roles.ts";
import { qmHome } from "./paths.ts";

/** Selection is local. No catalogue, provider probe or summarisation call
 * participates in ranking. Only the chosen connection can be opened. */
type Evidence = {
  spec: ModelSpec;
  run: string;
  cohort: string;
  verified: number;
  trials: number;
  durationMs: number;
  estimate: number;
  unit: string;
  notional: boolean;
  warm: boolean;
  required: number;
  capacity: number;
};

export type RouteInput = {
  current: string;
  context: number;
  cached: number;
  draft: number;
  cap?: number | null;
};

export function readEvidence(entry: AutoCandidate): RunFile {
  if (!/^[a-zA-Z0-9_-]+$/.test(entry.run)) throw Error("Invalid evaluation ID.");
  const file = join(qmHome(), "evals", "runs", entry.run, "run.json");
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw Error("Cannot read evaluation " + entry.run + ".");
  }
}

function score(entry: AutoCandidate, run: RunFile, input: RouteInput): Evidence {
  const spec = parseModelSpec(entry.model);
  if ("problem" in spec) throw Error(spec.problem);
  if (run?.format !== 1 || run.id !== entry.run || !run.endedAt || run.paid !== true || specText(run) !== entry.model ||
    !run.harness?.commit || !run.tasks?.length || !run.trials?.length || !Number.isSafeInteger(run.settings?.trials) ||
    run.trials.length !== run.tasks.length * run.settings.trials) throw Error("Incomplete or mismatched evidence for " + entry.model + ".");
  const tasks = run.tasks.map(task => {
    const trials = run.trials.filter(t => t.task === task.name && t.taskHash === task.hash);
    if (!task.hash || !task.revision || trials.length !== run.settings.trials ||
      trials.some(t => !Number.isSafeInteger(t.trial) || t.trial < 1 || t.trial > run.settings.trials) ||
      new Set(trials.map(t => t.trial)).size !== trials.length) throw Error("Unmatched trials in " + entry.run + ".");
    return [task.name, task.hash, task.revision].join("/");
  }).sort();
  if (new Set(tasks).size !== tasks.length) throw Error("Duplicate task in " + entry.run + ".");
  const cohort = JSON.stringify([run.harness.commit, run.settings.overrides ?? {}, run.settings.trials, tasks]);
  const table = loadPriceTable(spec.provider);
  const price = priceFor(table, spec.model);
  const capacity = table.models[spec.model]?.contextLimit;
  if (!price || !capacity || !Number.isFinite(capacity) || !(price.perTokens > 0) ||
    ![price.input, price.output, price.cacheRead, price.cacheWrite].every(n => Number.isFinite(n) && n >= 0)) {
    throw Error("Missing local price or context limit for " + entry.model + ".");
  }
  let verified = 0, cost = 0, durationMs = 0, output = 0;
  for (const trial of run.trials) {
    const t = trial.tokens;
    if (!t || !Number.isSafeInteger(trial.requests) || trial.requests < 0 || (trial.verified && !trial.requests) ||
      ![t.input, t.output, t.cacheRead, t.cacheWrite, trial.durationMs].every(n => Number.isFinite(n) && n >= 0)) {
      throw Error("Missing usage in " + entry.run + ".");
    }
    if (trial.outcome === "completed" && trial.verified === true) verified++;
    cost += costOf(t, price, spec.provider).amount;
    durationMs += trial.durationMs;
    output = Math.max(output, Math.ceil(t.output / Math.max(1, trial.requests)));
  }
  // Charge a cold prefix on a switch. Count only previously reported
  // cache reads as potentially reusable. No cache hit is guaranteed.
  const cached = entry.model === input.current ? Math.min(input.cached, input.context) : 0;
  const prompt = input.context + input.draft;
  const prefix = ((prompt - cached) * price.input + cached * price.cacheRead) / price.perTokens;
  const estimate = verified ? (cost + prefix * run.trials.length) / verified : Infinity;
  const required = prompt + output;
  return { spec, run: entry.run, cohort, verified, trials: run.trials.length, durationMs: durationMs / run.trials.length,
    estimate, unit: price.unit, notional: !!price.notional, warm: cached > 0, required,
    capacity: Math.floor(capacity * (input.cap ?? 1)) };
}

export function routeModel(allow: readonly AutoCandidate[], objective: Objective, input: RouteInput,
  available: (provider: ModelSpec["provider"]) => boolean = loggedIn, read = readEvidence) {
  const scores = allow.map(entry => score(entry, read(entry), input));
  const first = scores[0];
  if (!first || scores.some(s => s.cohort !== first.cohort)) throw Error("Choose completed runs with the same tasks, revisions, trial counts and harness settings.");
  if (scores.some(s => s.unit !== first.unit || s.notional !== first.notional)) throw Error("Auto needs comparable prices. Keep billed and notional plans separate.");
  const capable = scores.filter(s => s.verified && Number.isFinite(s.estimate) && s.required <= s.capacity && available(s.spec.provider));
  if (!capable.length) throw Error("No approved model has a verified result, enough context and a login.");
  const quality = (s: Evidence) => s.verified / s.trials;
  // Balanced gives equal weight to normalised time and unit cost per
  // verified task. A tie stays on the current model.
  const maxTime = Math.max(...capable.map(s => s.durationMs / quality(s)), 1);
  const maxCost = Math.max(...capable.map(s => s.estimate)) || 1;
  const balanced = (s: Evidence) => s.estimate / maxCost + (s.durationMs / quality(s)) / maxTime;
  const tie = (s: Evidence) => Number(specText(s.spec) === input.current);
  capable.sort((a, b) => (objective === "quality" ? quality(b) - quality(a) : objective === "balanced" ? balanced(a) - balanced(b) : 0)
    || a.estimate - b.estimate || quality(b) - quality(a) || tie(b) - tie(a));
  const best = capable[0]!;
  const label = { economy: "Economy", balanced: "Balanced", quality: "Maximum quality" }[objective];
  const note = label + ", " + best.verified + "/" + best.trials + " verified, " +
    best.estimate.toPrecision(4) + " " + best.unit + (best.notional ? " notional" : "") +
    " estimated per verified task, " + (best.warm ? "reuse possible" : "cold estimate") + ", run " + best.run;
  return { ...best.spec, required: best.required, note, run: best.run, estimate: best.estimate, unit: best.unit, notional: best.notional };
}
