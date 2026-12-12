import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { resolve } from "node:path";
import { compareRuns, CompareError, loadRun } from "./compare.ts";
import { GatewayError, isProvider, PROVIDERS, type ProviderName } from "../gateway.ts";
import { ConfigError, loadSettings } from "../settings.ts";
import { OverrideError, parseOverride, runEvaluation, type SettingOverrides } from "./run.ts";
import { TaskError } from "./task.ts";
import { CHANGES } from "./changes.ts";
import { estimateChange } from "./replay-estimates.ts";
import { buildReport, DEFAULT_MIN_TRIALS, relativeTo, ReportError } from "./report.ts";

/** `qm eval ...` (milestone nine, ticket 07). */

export class EvalUsageError extends Error {}

export const EVAL_USAGE =
  "usage: qm eval run <suite> [--provider <name>] [--model <[provider/]id>] [--trials N] [--label <text>] [--set <key>=<value>]... [--keep] [--yes] [--out <folder>]\n" +
  "       qm eval compare <baseline run> <candidate run> [--out <file.md>] [--any]\n" +
  "       qm eval report <baseline run> [<change run>...] [--estimate] [--min-trials N] [--out <file.md>]\n" +
  "       qm eval estimate-changes <run> [--change <name>]...";

export type EvalIo = {
  say: (line: string) => void;
  ask: (question: string) => Promise<string | undefined>;
  /** Where the comparison's Markdown goes without --out; default stdout. */
  write?: (text: string) => void;
};

/** `qm eval compare <baseline> <candidate> [--out file.md] [--any]`: the Markdown, to stdout or the file. */
function compareCommand(rest: string[], io: EvalIo): number {
  let parsed;
  try {
    parsed = parseArgs({ args: rest, allowPositionals: true, options: { out: { type: "string" }, any: { type: "boolean" } } });
  } catch (error) {
    throw new EvalUsageError(`${(error as Error).message}\n${EVAL_USAGE}`);
  }
  const { values, positionals } = parsed;
  if (positionals.length !== 2) throw new EvalUsageError(EVAL_USAGE);
  try {
    const markdown = compareRuns(loadRun(positionals[0]!), loadRun(positionals[1]!), { any: Boolean(values.any) });
    if (values.out) {
      const out = resolve(values.out);
      writeFileSync(out, markdown, "utf8");
      io.say(`qm: written ${out}`);
    } else {
      (io.write ?? ((text: string) => process.stdout.write(text)))(markdown);
    }
    return 0;
  } catch (error) {
    if (error instanceof CompareError) throw new EvalUsageError(error.message);
    throw error;
  }
}

/** Markdown to the file named by --out, or to stdout. */
function writeOut(markdown: string, out: string | undefined, io: EvalIo): void {
  if (out) {
    const path = resolve(out);
    writeFileSync(path, markdown, "utf8");
    io.say(`qm: written ${path}`);
  } else (io.write ?? ((text: string) => process.stdout.write(text)))(markdown);
}

/**
 * `qm eval report <baseline> [<change run>...] [--estimate] [--min-trials N] [--out file.md]` (milestone 7B,
 * ticket 06): the before/after report, each change's run found by its --set overrides.
 */
function reportCommand(rest: string[], io: EvalIo): number {
  let parsed;
  try {
    parsed = parseArgs({ args: rest, allowPositionals: true, options: { out: { type: "string" }, estimate: { type: "boolean" }, "min-trials": { type: "string" } } });
  } catch (error) {
    throw new EvalUsageError(`${(error as Error).message}\n${EVAL_USAGE}`);
  }
  const { values, positionals } = parsed;
  if (positionals.length < 1) throw new EvalUsageError(EVAL_USAGE);
  const minTrials = values["min-trials"] === undefined ? DEFAULT_MIN_TRIALS : Number(values["min-trials"]);
  if (!(Number.isInteger(minTrials) && minTrials > 0)) throw new EvalUsageError("--min-trials takes a whole number above 0");
  try {
    const [baseline, ...runs] = positionals.map((name) => loadRun(name));
    const markdown = buildReport({ baseline: baseline!, runs, estimate: Boolean(values.estimate), minTrials, showPath: relativeTo(process.cwd()) });
    writeOut(markdown, values.out, io);
    return 0;
  } catch (error) {
    if (error instanceof CompareError || error instanceof ReportError) throw new EvalUsageError(error.message);
    throw error;
  }
}

/** `qm eval estimate-changes <run> [--change name]...`: each replay-able change over the run's recorded sessions, as a table. */
function estimateCommand(rest: string[], io: EvalIo): number {
  let parsed;
  try {
    parsed = parseArgs({ args: rest, allowPositionals: true, options: { change: { type: "string", multiple: true } } });
  } catch (error) {
    throw new EvalUsageError(`${(error as Error).message}\n${EVAL_USAGE}`);
  }
  const { values, positionals } = parsed;
  if (positionals.length !== 1) throw new EvalUsageError(EVAL_USAGE);
  const able = CHANGES.filter((c) => c.replay && !c.pending);
  const names = values.change ?? able.map((c) => c.id);
  const unknown = names.find((n) => !able.some((c) => c.id === n));
  if (unknown !== undefined) throw new EvalUsageError(`no replay-able change "${unknown}"; there are: ${able.map((c) => c.id).join(", ")}`);
  let loaded;
  try {
    loaded = loadRun(positionals[0]!);
  } catch (error) {
    if (error instanceof CompareError) throw new EvalUsageError(error.message);
    throw error;
  }
  const lines = [
    "| Change | Replay flags | Sessions | Tokens sent (≈) | With the change (≈) | Difference | Verified | Evidence lost |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const name of names) {
    const e = estimateChange(loaded.run, able.find((c) => c.id === name)!);
    const d = e.total.tokens - e.total.recordedTokens;
    const share = e.total.recordedTokens ? ` (${((d / e.total.recordedTokens) * 100).toFixed(1)}%)` : "";
    const skipped = e.skipped.length > 0 ? ` (${e.skipped.length} not replayed)` : "";
    lines.push(`| ${name} | \`${e.flags}\` | ${e.trials.length}${skipped} | ${e.total.recordedTokens} | ${e.total.tokens} | ${d}${share} | ${e.verified ? "yes" : "no"} | ${e.lost} |`);
  }
  writeOut(lines.join("\n") + "\n", undefined, io);
  return 0;
}

/** The provider and model:`--model provider/id`, or `--provider` and `--model`, or the config's defaults. */
function chooseModel(values: { provider?: string; model?: string }): { provider: ProviderName; model: string } {
  let provider = values.provider;
  let model = values.model;
  const slash = model?.indexOf("/") ?? -1;
  if (model && slash > 0 && provider === undefined && isProvider(model.slice(0, slash))) {
    provider = model.slice(0, slash);
    model = model.slice(slash + 1);
  }
  if (provider === undefined || model === undefined) {
    const { settings } = loadSettings(process.cwd());
    provider ??= settings.provider ?? undefined;
    if (model === undefined && (settings.provider === null || settings.provider === provider)) model = settings.model ?? undefined;
  }
  if (!provider) throw new EvalUsageError(`name a provider with --provider or --model <provider>/<id>: ${PROVIDERS.join(", ")}`);
  if (!isProvider(provider)) throw new EvalUsageError(`unknown provider "${provider}". Known: ${PROVIDERS.join(", ")}`);
  if (!model) throw new EvalUsageError("name a model with --model");
  return { provider, model };
}

/** Run `qm eval` with its arguments; the exit code. `EvalUsageError` for arguments that will not do. */
export async function evalCommand(args: string[], io: EvalIo): Promise<number> {
  const [sub, ...rest] = args;
  if (sub === "compare") return compareCommand(rest, io);
  if (sub === "report") return reportCommand(rest, io);
  if (sub === "estimate-changes") return estimateCommand(rest, io);
  if (sub !== "run") throw new EvalUsageError(EVAL_USAGE);
  let parsed;
  try {
    parsed = parseArgs({
      args: rest,
      allowPositionals: true,
      options: {
        provider: { type: "string" },
        model: { type: "string" },
        trials: { type: "string" },
        label: { type: "string" },
        set: { type: "string", multiple: true },
        keep: { type: "boolean" },
        yes: { type: "boolean" },
        out: { type: "string" },
      },
    });
  } catch (error) {
    throw new EvalUsageError(`${(error as Error).message}\n${EVAL_USAGE}`);
  }
  const { values, positionals } = parsed;
  if (positionals.length !== 1) throw new EvalUsageError(EVAL_USAGE);
  const trials = values.trials === undefined ? 1 : Number(values.trials);
  if (!(Number.isInteger(trials) && trials > 0 && trials <= 100)) throw new EvalUsageError("--trials takes a whole number from 1 to 100");
  try {
    // `--set code.enabled=false`: a setting put over every trial's (milestone eleven, ticket 05), recorded in run.json.
    const overrides: SettingOverrides = {};
    for (const text of values.set ?? []) {
      const { key, value } = parseOverride(text);
      overrides[key] = value;
    }
    const { provider, model } = chooseModel(values);
    const result = await runEvaluation({
      suite: resolve(positionals[0]!),
      provider,
      model,
      trials,
      ...(values.label ? { label: values.label } : {}),
      ...(Object.keys(overrides).length > 0 ? { overrides } : {}),
      keep: Boolean(values.keep),
      yes: Boolean(values.yes),
      ...(values.out ? { runsDir: resolve(values.out) } : {}),
      say: io.say,
      ask: io.ask,
    });
    if (!result.ran) {
      io.say(`qm: ${result.reason}.`);
      return 1;
    }
    io.say(`qm: written ${result.path}`);
    return 0;
  } catch (error) {
    if (error instanceof TaskError || error instanceof GatewayError || error instanceof ConfigError || error instanceof OverrideError) throw new EvalUsageError(error.message);
    throw error;
  }
}
