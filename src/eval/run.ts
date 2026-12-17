import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import pkg from "../../package.json";
import { runCheck } from "../checks/run.ts";
import type { CheckOutcome, Verdict } from "../checks/verdict.ts";
import type { TurnUsage, Tokens } from "../cost.ts";
import { FileOutputStore } from "../context/output-store.ts";
import { loadExtensions } from "../extensions.ts";
import { connect as gatewayConnect, type Connection, type ProviderName } from "../gateway.ts";
import { gitInfo } from "../workspace.ts";
import { qmHome, sessionsDir } from "../paths.ts";
import { newSessionId, readRecord } from "../record.ts";
import { Session } from "../runner.ts";
import { isSettingKey, loadSettings, settingProblem, SETTING_KEYS, type LoadedSettings, type SettingKey, type Settings } from "../settings.ts";
import { chooseShell } from "../tools/shell.ts";
import { buildCommit } from "../version.ts";
import { earlierRuns, estimate, estimateWords, type Estimate } from "./estimate.ts";
import { addSplit, addTokens, classify, figuresCostWords, noTokens, TRIAL_OUTCOMES, usageFigures, type CostSplit, type TrialOutcome } from "./outcome.ts";
import { loadSuite, type EvalTask } from "./task.ts";
import { addTrialWorktree, removeTrialWorktree, taskRepo } from "./worktree.ts";

/**
 * `qm eval run` (milestone nine, ticket 07): each task's trials, one after
 * another, each in a clean worktree at the task's revision: the task's setup,
 * then a headless session (as `qm run`, at the yolo level, in the worktree)
 * sent the task's prompt, then the checks, judged by the verdict. Recorded in
 * `<home>/evals/runs/<run id>/run.json`, rewritten after every trial; each
 * trial's session has its own record, named by its session id.
 */

/** What a check came to at the end of a trial, from the verdict. */
export type TrialCheck = { name: string; required: boolean; outcome: CheckOutcome; baseline?: "pass" | "fail" | "timeout" };

export type Trial = {
  task: string;
  /** The `task.json` the trial ran, by SHA-256. */
  taskHash: string;
  /** From 1. */
  trial: number;
  outcome: TrialOutcome;
  /** The outcome's reason in words. */
  why: string;
  /** The session's id and record; absent when no session started. */
  sessionId?: string;
  record?: string;
  /** The worktree's folder, and whether it was kept (`--keep`). */
  worktree?: string;
  kept: boolean;
  /** The setup command's result, when the task has one. */
  setup?: { exitCode?: number; timedOut?: true; durationMs: number; tail: string; outputRef: string };
  /** The verdict after the session; absent when the checks never ran. */
  verified?: boolean;
  whyNot?: string[];
  checks?: TrialCheck[];
  /** Distinct files the session changed. */
  filesChanged: number;
  /** Developer interventions: none in a headless run. */
  interventions: number;
  startedAt: string;
  /** The whole trial, worktree to removal; and the session alone (its turn, baseline checks included). */
  durationMs: number;
  sessionMs?: number;
  requests: number;
  tokens: Tokens;
  /** The cost split into input, output, cache reads and cache writes, per provider and unit, notional apart from billed. */
  cost: CostSplit[];
  /** Providers of turns with no price: the cost is then only part of the whole. */
  unpriced: string[];
  /** How many turns had no price (ticket 04); absent in runs before it. */
  unknownTurns?: number;
  /** Includes the chief and all started workers. Absent on old chief-only captures. */
  accounting?: { revision: string | null; models: string[]; complete: boolean; workers: number; retries: number };
  /** The settings the session ran on, as its `session_start` recorded them. */
  settings?: Settings;
};

export type RunFile = {
  /** The run.json format. */
  format: 1;
  id: string;
  label?: string;
  suite: string;
  provider: string;
  model: string;
  /** The harness that ran it: Quartermaster's version and commit. */
  harness: { version: string; commit: string };
  /**
   * The run's own settings; each trial's session settings are in its trial. `overrides`: the settings `--set` put
   * over every trial's (milestone eleven, ticket 05), by dotted key: `{ "code.enabled": false }` for a run without the code tools.
   */
  settings: { trials: number; permissionLevel: "yolo"; keep: boolean; overrides?: SettingOverrides };
  /** True when the provider is not on this machine, so the run costs money. */
  paid: boolean;
  /** The estimate given before a paid run; absent for a free run. */
  estimate?: Estimate;
  tasks: { name: string; hash: string; folder: string; repo: string; revision: string; checks: "task" | "project"; timeoutMinutes: number }[];
  startedAt: string;
  endedAt?: string;
  durationMs?: number;
  trials: Trial[];
  totals: { trials: number; outcomes: Record<TrialOutcome, number>; durationMs: number; requests: number; tokens: Tokens; cost: CostSplit[]; unpriced: string[]; unknownTurns?: number };
};

export type EvalRunOptions = {
  /** The suite: a folder of task folders, or one task folder. */
  suite: string;
  provider: ProviderName;
  model: string;
  /** Trials per task. Default 1. */
  trials?: number;
  label?: string;
  /** Keep each trial's worktree instead of removing it. */
  keep?: boolean;
  /** Settings put over each trial's, after its config files and before the task's checks: `--set key=value`. */
  overrides?: SettingOverrides;
  /** Do not ask before a paid run. */
  yes?: boolean;
  /** Where runs are written; default `<home>/evals/runs`. */
  runsDir?: string;
  /** Progress, one line at a time. */
  say: (line: string) => void;
  /** Asks the developer, before a paid run; undefined when input has ended. */
  ask: (question: string) => Promise<string | undefined>;
  /** Makes each session's connection; default the gateway's `connect`. */
  connect?: (provider: ProviderName, model: string) => Promise<Connection>;
  /** Whether the run costs money; by default, when the provider's address is not this machine's (`costsMoney`). */
  paid?: boolean;
};

/** Settings by dotted key (`code.enabled`), each put over every trial's session settings. */
export type SettingOverrides = Partial<Record<SettingKey, unknown>>;

/** A setting override that is not a setting, or not a value it takes. */
export class OverrideError extends Error {}

/**
 * `key=value` as `--set` takes it: the value is JSON when it parses (`false`, `3`, `["ls"]`), else the text
 * itself (`bash`). `OverrideError` saying why for an unknown key or a value the setting does not take.
 */
export function parseOverride(text: string): { key: SettingKey; value: unknown } {
  const eq = text.indexOf("=");
  if (eq <= 0) throw new OverrideError(`--set takes key=value, such as code.enabled=false, not "${text}"`);
  const key = text.slice(0, eq).trim();
  const raw = text.slice(eq + 1);
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    value = raw;
  }
  checkOverride(key, value);
  return { key: key as SettingKey, value };
}

function checkOverride(key: string, value: unknown): asserts key is SettingKey {
  if (!isSettingKey(key)) throw new OverrideError(`--set: "${key}" is not a setting (qm config lists them)`);
  const wrong = settingProblem(key, value);
  if (wrong) throw new OverrideError(`--set: "${key}" cannot be ${JSON.stringify(value)}: it ${wrong}`);
}

/** The settings with the overrides put over them, a copy; the checks' list as a whole value. */
export function withOverrides(loaded: LoadedSettings, overrides: SettingOverrides): LoadedSettings {
  // A CLI override is explicit even if the underlying config used defaults.
  // Otherwise Maximum silently replaces it when selecting preview rules.
  const sources = { ...loaded.sources };
  const settings = structuredClone(loaded.settings) as unknown as Record<string, any>;
  for (const key of SETTING_KEYS) {
    if (!Object.hasOwn(overrides, key)) continue;
    const parts = key.split(".");
    const leaf = parts.pop()!;
    let node = settings;
    for (const part of parts) node = node[part];
    node[leaf] = structuredClone(overrides[key]);
    sources[key] = "evaluation";
  }
  return { ...loaded, sources, settings: settings as unknown as Settings };
}

export type EvalRunResult = { ran: true; run: RunFile; path: string } | { ran: false; reason: string };

/** The default folder of runs. */
export const runsDirDefault = () => join(qmHome(), "evals", "runs");

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/**
 * Whether sessions on this connection cost money: every provider does, except
 * one served from this machine (the fake provider the tests and the done-when
 * fixture run against, or a local model server).
 */
export function costsMoney(connection: Pick<Connection, "model">): boolean {
  try {
    return !LOOPBACK.has(new URL(connection.model.baseUrl).hostname.toLowerCase());
  } catch {
    return true;
  }
}

const emptyOutcomes = () => Object.fromEntries(TRIAL_OUTCOMES.map((o) => [o, 0])) as Record<TrialOutcome, number>;

/** The run's totals over its trials so far. */
export function totalsOf(trials: readonly Trial[]): RunFile["totals"] {
  const totals: RunFile["totals"] = { trials: trials.length, outcomes: emptyOutcomes(), durationMs: 0, requests: 0, tokens: noTokens(), cost: [], unpriced: [], unknownTurns: 0 };
  for (const trial of trials) {
    totals.unknownTurns! += trial.unknownTurns ?? (trial.unpriced.length > 0 ? trial.unpriced.length : 0);
    totals.outcomes[trial.outcome]++;
    totals.durationMs += trial.durationMs;
    totals.requests += trial.requests;
    addTokens(totals.tokens, trial.tokens);
    for (const split of trial.cost) addSplit(totals.cost, split);
    for (const provider of trial.unpriced) if (!totals.unpriced.includes(provider)) totals.unpriced.push(provider);
  }
  return totals;
}

/** Written whole under another name, then renamed: a reader never sees half a run. */
function writeRun(path: string, run: RunFile): void {
  const part = `${path}.${process.pid}.part`;
  writeFileSync(part, JSON.stringify(run, null, 2) + "\n", "utf8");
  renameSync(part, path);
}

/** Run a suite. Throws `TaskError` for a suite that cannot be used and `GatewayError` when the provider cannot be reached, before anything runs. */
export async function runEvaluation(options: EvalRunOptions): Promise<EvalRunResult> {
  const trials = options.trials ?? 1;
  const overrides = options.overrides ?? {};
  for (const [key, value] of Object.entries(overrides)) checkOverride(key, value);
  const tasks = loadSuite(options.suite);
  const connect = options.connect ?? gatewayConnect;
  // Connected once before anything runs: no credentials, or an unknown model, stops the run here.
  const first = await connect(options.provider, options.model);
  const paid = options.paid ?? costsMoney(first);
  const runsDir = options.runsDir ?? runsDirDefault();
  let found: Estimate | undefined;
  if (paid) {
    found = estimate(earlierRuns(runsDir), tasks, options.provider, options.model, trials);
    const count = tasks.length * trials;
    const what = `${count} ${count === 1 ? "trial" : "trials"} (${tasks.length} ${tasks.length === 1 ? "task" : "tasks"} × ${trials}) on ${options.provider}/${options.model}`;
    options.say(`qm: ${what}: ${estimateWords(found, tasks.length)}.`);
    if (!options.yes) {
      const answer = (await options.ask("Run it? [y/N] "))?.trim().toLowerCase();
      if (answer !== "y" && answer !== "yes") return { ran: false, reason: "not confirmed: nothing was run" };
    }
  }
  const id = newSessionId();
  const dir = join(runsDir, id);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "run.json");
  const started = Date.now();
  const run: RunFile = {
    format: 1,
    id,
    ...(options.label ? { label: options.label } : {}),
    suite: options.suite,
    provider: options.provider,
    model: options.model,
    harness: { version: pkg.version, commit: buildCommit() },
    settings: { trials, permissionLevel: "yolo", keep: Boolean(options.keep), ...(Object.keys(overrides).length > 0 ? { overrides } : {}) },
    paid,
    ...(found ? { estimate: found } : {}),
    tasks: tasks.map((t) => ({ name: t.name, hash: t.hash, folder: t.folder, repo: t.repo, revision: t.revision, checks: t.checks ? "task" : "project", timeoutMinutes: t.timeoutMinutes })),
    startedAt: new Date(started).toISOString(),
    trials: [],
    totals: totalsOf([]),
  };
  writeRun(path, run);
  options.say(`qm: evaluation run ${id}: ${path}`);
  const store = new FileOutputStore(join(dir, "outputs"));
  for (const task of tasks) {
    for (let n = 1; n <= trials; n++) {
      const trial = await runTrial(task, n, { ...options, connect, store, runId: id });
      run.trials.push(trial);
      run.totals = totalsOf(run.trials);
      writeRun(path, run);
      const costText = figuresCostWords(trial);
      const cost = costText ? `, ${costText}` : "";
      options.say(`qm: ${task.name} #${n}: ${trial.outcome} (${trial.why}); ${(trial.durationMs / 1000).toFixed(1)} s, ${tokenTotal(trial.tokens).toLocaleString("en-US")} tokens${cost}`);
    }
  }
  run.endedAt = new Date().toISOString();
  run.durationMs = Date.now() - started;
  writeRun(path, run);
  const o = run.totals.outcomes;
  options.say(
    `qm: ${run.totals.trials} trials: ${TRIAL_OUTCOMES.filter((k) => o[k] > 0).map((k) => `${o[k]} ${k}`).join(", ")}` +
      (figuresCostWords(run.totals) ? `; cost ${figuresCostWords(run.totals)}` : ""),
  );
  return { ran: true, run, path };
}

const tokenTotal = (t: Tokens) => t.input + t.output + t.cacheRead + t.cacheWrite;

type TrialContext = EvalRunOptions & {
  connect: (provider: ProviderName, model: string) => Promise<Connection>;
  store: FileOutputStore;
  runId: string;
};

/** One trial, start to end; never throws: what goes wrong is its `error` outcome. */
async function runTrial(task: EvalTask, n: number, ctx: TrialContext): Promise<Trial> {
  const started = Date.now();
  const base = { task: task.name, taskHash: task.hash, trial: n, kept: false, filesChanged: 0, interventions: 0, startedAt: new Date(started).toISOString() };
  const empty = { requests: 0, tokens: noTokens(), cost: [] as CostSplit[], unpriced: [] as string[] };
  let repo: string | undefined;
  let worktree: string | undefined;
  let trial: Trial;
  try {
    repo = await taskRepo(task);
    worktree = await addTrialWorktree(repo, task.revision, `${ctx.runId.split("-").at(-1)}-${task.name}-${n}`);
    trial = await sessionTrial(task, worktree, ctx, base, started);
  } catch (error) {
    trial = { ...base, ...empty, outcome: "error", why: error instanceof Error ? error.message : String(error), durationMs: 0, ...(worktree ? { worktree } : {}) };
  }
  if (repo && worktree) {
    if (ctx.keep) trial.kept = true;
    else await removeTrialWorktree(repo, worktree).catch(() => {});
  }
  trial.durationMs = Date.now() - started;
  return trial;
}

type TrialBase = Pick<Trial, "task" | "taskHash" | "trial" | "kept" | "filesChanged" | "interventions" | "startedAt">;

/** Setup, the session, its checks and the outcome, in a worktree made for it. */
async function sessionTrial(task: EvalTask, worktree: string, ctx: TrialContext, base: TrialBase, started: number): Promise<Trial> {
  const empty = { requests: 0, tokens: noTokens(), cost: [] as CostSplit[], unpriced: [] as string[] };
  const revision = (await gitInfo(worktree))?.head ?? null;
  const at = { ...base, worktree };
  // The worktree's settings, as a session there would get them, with the run's overrides over them (`--set`), the
  // task's checks in place of the project's, and the baseline always on: a regression is a check passing at the
  // revision that fails after the session.
  const loaded: LoadedSettings = withOverrides(loadSettings(worktree), ctx.overrides ?? {});
  const checks = { ...loaded.settings.checks, baseline: true, ...(task.checks ? { list: task.checks, knownFailures: [] } : {}) };
  const settings: LoadedSettings = { ...loaded, settings: { ...loaded.settings, checks } };
  let setup: Trial["setup"];
  if (task.setup) {
    const shell = chooseShell(settings.settings.shell);
    if (!shell) return { ...at, ...empty, outcome: "error", why: "the setup's shell, Git Bash, was not found", durationMs: 0 };
    const result = await runCheck({ command: task.setup, timeoutSeconds: task.timeoutMinutes * 60 }, worktree, { shell, store: ctx.store });
    setup = {
      ...(result.exitCode !== undefined ? { exitCode: result.exitCode } : {}),
      ...(result.timedOut ? { timedOut: true as const } : {}),
      durationMs: result.durationMs,
      tail: result.tail,
      outputRef: result.outputRef,
    };
    if (result.exitCode !== 0) {
      const how = result.timedOut ? "timed out" : result.missing ? "command not found" : `exit code ${result.exitCode}`;
      return { ...at, ...empty, setup, outcome: "error", why: `the setup failed (${how})`, durationMs: 0 };
    }
  }
  const connection = await ctx.connect(ctx.provider, ctx.model);
  const sessionId = newSessionId();
  const extensions = await loadExtensions({ cwd: worktree, settings, model: connection.model.id, sessionId });
  const workers = new Set<string>();
  const session = new Session({ connection, cwd: worktree, permissionLevel: "yolo", settings, extensions,
    onEvent(event) { if (event.type === "worker_started") workers.add(event.workerId); },
  });
  const ids = { sessionId: session.record.sessionId, record: session.record.path };
  const sessionStarted = Date.now();
  let timedOut = false;
  // Past the limit, interrupted again and again until the turn returns: the baseline checks run inside
  // the turn before its first request, and stopping them alone would let the turn go on.
  let again: ReturnType<typeof setInterval> | undefined;
  const timer = setTimeout(() => {
    timedOut = true;
    session.interrupt();
    again = setInterval(() => session.interrupt(), 200);
  }, task.timeoutMinutes * 60_000);
  let turnOk = false;
  let verdict: Verdict | undefined;
  let error: string | undefined;
  try {
    turnOk = await session.turn(task.prompt);
    // Both arms get the same optional, task-hashed recovery opportunity.
    if (turnOk && !timedOut && !session.ended && !session.lastTurnInterrupted && task.recoveryPrompt &&
        session.verdict().checks.some(check => check.required && check.outcome === "fail-new" && !check.latest?.baseline)) {
      turnOk = await session.turn(task.recoveryPrompt);
    }
    // As `qm run` ends: an extension's `session_ending` may run one more turn.
    if (turnOk && !timedOut) await session.ending("user_exit");
  } catch (e) {
    error = `the session failed: ${e instanceof Error ? e.message : String(e)}`;
  } finally {
    clearTimeout(timer);
    clearInterval(again);
  }
  const interrupted = timedOut || session.lastTurnInterrupted;
  const sessionMs = Date.now() - sessionStarted;
  try {
    if (!session.ended) {
      // A turn that changed files ran the checks at its end (ticket 03): when every check's latest run is
      // that run, on the files as they are now, it is the verdict; otherwise (the baseline alone, a check
      // stale, skipped or never run) the checks run here.
      const now = session.verdict();
      const current = now.checks.every((c) => c.latest !== undefined && !c.latest.baseline && c.outcome !== "stale" && c.outcome !== "skipped");
      verdict = current ? now : await session.runChecks();
    }
  } catch (e) {
    error ??= `the checks failed to run: ${e instanceof Error ? e.message : String(e)}`;
  }
  session.end("user_exit");
  const accounting = { revision, models: [] as string[], complete: true, workers: workers.size, retries: 0 };
  const incomplete = () => { accounting.complete = false; };
  const events = readRecord(session.record.path, incomplete);
  const filesChanged = new Set(events.filter((e) => e.type === "file_changed").map((e) => String(e.path))).size;
  // Worker lifecycle events are live, not in the chief record. Eval workers cannot
  // delegate. Read only this trial's workers, never scan unrelated sessions.
  const turns: TurnUsage[] = [];
  function collect(record: typeof events) {
    const usage = record.filter(e => e.type === "turn_usage") as unknown as TurnUsage[];
    if (!record.some(e => e.type === "session_end") || !usage.length || usage.some(t => t.countedLocally || t.cacheReported === false || !t.requests)) incomplete();
    for (const event of record) {
      if (event.type === "model_changed") incomplete();
      if (event.type === "request_retry" && event.waitFrom !== "renewed-token") accounting.retries++;
      if (event.type === "request_failed" && event.sent !== false && ![400, 401, 403, 404, 413, 429].includes(Number(event.status))) incomplete();
    }
    for (const turn of usage) {
      const model = turn.provider + "/" + turn.model;
      if (!accounting.models.includes(model)) accounting.models.push(model);
    }
    turns.push(...usage);
  }
  collect(events);
  for (const worker of workers) {
    try {
      const record = readRecord(join(sessionsDir(), worker + ".jsonl"), incomplete);
      if (record.some(e => e.type === "started_from" && e.kind === "brief" && e.chief === sessionId)) collect(record);
      else incomplete();
    } catch { incomplete(); }
  }
  const figures = usageFigures(turns);
  const recorded = events.find((e) => e.type === "session_start")?.settings as Settings | undefined;
  const { outcome, why } = classify({ ...(error !== undefined ? { error } : {}), timedOut, turnOk, interrupted, filesChanged, ...(verdict ? { verdict } : {}) });
  return {
    ...at,
    ...ids,
    outcome,
    why,
    ...(setup ? { setup } : {}),
    ...(verdict
      ? {
          verified: verdict.verified,
          whyNot: verdict.whyNot,
          checks: verdict.checks.map((c) => ({
            name: c.name,
            required: c.required,
            outcome: c.outcome,
            ...(c.baseline ? { baseline: c.baseline.timedOut ? ("timeout" as const) : c.baseline.exitCode === 0 ? ("pass" as const) : ("fail" as const) } : {}),
          })),
        }
      : {}),
    filesChanged,
    durationMs: Date.now() - started,
    sessionMs,
    accounting,
    ...figures,
    ...(recorded ? { settings: recorded } : {}),
  };
}
