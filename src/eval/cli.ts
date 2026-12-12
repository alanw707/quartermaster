import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { resolve } from "node:path";
import { compareRuns, CompareError, loadRun } from "./compare.ts";
import { GatewayError, isProvider, PROVIDERS, type ProviderName } from "../gateway.ts";
import { ConfigError, loadSettings } from "../settings.ts";
import { OverrideError, parseOverride, runEvaluation, type SettingOverrides } from "./run.ts";
import { TaskError } from "./task.ts";

/** `qm eval ...` (milestone nine, ticket 07). */

export class EvalUsageError extends Error {}

export const EVAL_USAGE =
  "usage: qm eval run <suite> [--provider <name>] [--model <[provider/]id>] [--trials N] [--label <text>] [--set <key>=<value>]... [--keep] [--yes] [--out <folder>]\n" +
  "       qm eval compare <baseline run> <candidate run> [--out <file.md>] [--any]";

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

/** The provider and model: `--model provider/id`, or `--provider` and `--model`, or the config's defaults. */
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
