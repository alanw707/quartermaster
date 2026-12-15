import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { addSplit, costWords, figuresCostWords, TRIAL_OUTCOMES, type CostSplit, type TrialOutcome } from "./outcome.ts";
import { runsDirDefault, type RunFile, type Trial } from "./run.ts";
import { countTokensLocally } from "../cost.ts";
import { readRecord, type SessionEvent } from "../record.ts";
import { asOp } from "../tools/file-op.ts";

/**
 * `qm eval compare` (milestone nine, ticket 08): two runs side by side, per
 * task and in total, as Markdown. Tasks are matched by their `task.json`'s
 * hash; a task of the same name whose hash differs is "task changed" and is
 * left out of the totals, as is a task only one run has: the totals compare
 * like with like. Costs stay in their own provider, unit and notional or
 * billed: never added across. Every trial is linked to its session record.
 * Pure but for reading the run files.
 */

export class CompareError extends Error {}

export type LoadedRun = { run: RunFile; path: string };

/**
 * A run named by its run.json, its folder, or its id (in `runsDir`). Throws
 * `CompareError` when there is no such run or it cannot be read.
 */
export function loadRun(name: string, runsDir: string = runsDirDefault()): LoadedRun {
  const candidates = [resolve(name), join(resolve(name), "run.json"), join(runsDir, name, "run.json")];
  const path = candidates.find((p) => existsSync(p) && statSync(p).isFile());
  if (!path) throw new CompareError(`no evaluation run "${name}": not a run.json, a run's folder, or a run id in ${runsDir}`);
  let run: RunFile;
  try {
    run = JSON.parse(readFileSync(path, "utf8")) as RunFile;
  } catch (error) {
    throw new CompareError(`${path} cannot be read: ${(error as Error).message}`);
  }
  if (run?.format !== 1 || !Array.isArray(run.trials) || !Array.isArray(run.tasks)) throw new CompareError(`${path} is not an evaluation run's run.json`);
  return { run, path };
}

/** A run as the app's list shows it. */
export type RunSummary = {
  id: string;
  label?: string;
  suite: string;
  provider: string;
  model: string;
  startedAt: string;
  endedAt?: string;
  tasks: number;
  trials: number;
  outcomes: Record<TrialOutcome, number>;
  path: string;
};

/** The runs in `runsDir`, newest first; a run.json that cannot be read is listed in `skipped`. */
export function listRuns(runsDir: string = runsDirDefault()): { runs: RunSummary[]; skipped: { id: string; reason: string }[] } {
  const runs: RunSummary[] = [];
  const skipped: { id: string; reason: string }[] = [];
  if (!existsSync(runsDir)) return { runs, skipped };
  for (const id of readdirSync(runsDir)) {
    if (!existsSync(join(runsDir, id, "run.json"))) continue;
    try {
      const { run, path } = loadRun(join(runsDir, id), runsDir);
      runs.push({
        id: run.id,
        ...(run.label ? { label: run.label } : {}),
        suite: run.suite,
        provider: run.provider,
        model: run.model,
        startedAt: run.startedAt,
        ...(run.endedAt ? { endedAt: run.endedAt } : {}),
        tasks: run.tasks.length,
        trials: run.totals.trials,
        outcomes: run.totals.outcomes,
        path,
      });
    } catch (error) {
      skipped.push({ id, reason: (error as Error).message });
    }
  }
  runs.sort((a, b) => (a.startedAt < b.startedAt ? 1 : a.startedAt > b.startedAt ? -1 : 0));
  return { runs, skipped };
}

/** Two suite paths are the same suite (case aside on Windows). */
function sameSuite(a: string, b: string): boolean {
  const norm = (p: string) => (process.platform === "win32" ? resolve(p).toLowerCase() : resolve(p));
  return norm(a) === norm(b);
}

export type CompareOptions = {
  /** Compare runs of different suites. */
  any?: boolean;
  /** A trial's record as a link target; default its record's `file:` URL. Undefined: not linked. */
  link?: (trial: Trial) => string | undefined;
  /** A run.json's path as a link target; default its `file:` URL. Undefined: the path alone, unlinked. */
  linkFile?: (path: string) => string | undefined;
};

/** A task in both runs: matched by hash, or by name with a changed hash. */
type Pair = { name: string; was?: string; changed: boolean; a: Trial[]; b: Trial[]; hashA: string; hashB: string };

/** The tasks of the two runs, matched: by hash first, then by name ("task changed"); the rest are in one run only. */
export function matchTasks(a: RunFile, b: RunFile) {
  const trialsOf = (run: RunFile, name: string) => run.trials.filter((t) => t.task === name);
  const pairs: Pair[] = [];
  const leftA = [...a.tasks];
  const leftB = [...b.tasks];
  for (const tb of b.tasks) {
    const i = leftA.findIndex((ta) => ta.hash === tb.hash);
    if (i < 0) continue;
    const ta = leftA.splice(i, 1)[0]!;
    leftB.splice(leftB.indexOf(tb), 1);
    pairs.push({ name: tb.name, ...(ta.name !== tb.name ? { was: ta.name } : {}), changed: false, a: trialsOf(a, ta.name), b: trialsOf(b, tb.name), hashA: ta.hash, hashB: tb.hash });
  }
  for (const tb of [...leftB]) {
    const i = leftA.findIndex((ta) => ta.name === tb.name);
    if (i < 0) continue;
    const ta = leftA.splice(i, 1)[0]!;
    leftB.splice(leftB.indexOf(tb), 1);
    pairs.push({ name: tb.name, changed: true, a: trialsOf(a, ta.name), b: trialsOf(b, tb.name), hashA: ta.hash, hashB: tb.hash });
  }
  // In the candidate's order, as its suite lists them.
  const order = new Map(b.tasks.map((t, i) => [t.name, i]));
  pairs.sort((x, y) => order.get(x.name)! - order.get(y.name)!);
  return { pairs, onlyA: leftA.map((t) => ({ name: t.name, trials: trialsOf(a, t.name) })), onlyB: leftB.map((t) => ({ name: t.name, trials: trialsOf(b, t.name) })) };
}

/** The figures of a set of trials. */
export type Figures = {
  trials: number;
  outcomes: Record<TrialOutcome, number>;
  medianMs?: number;
  tokens: number;
  cost: CostSplit[];
  unpriced: string[];
  requests: number;
  /** Cache read tokens, and all the prompt's tokens (input, cache reads and writes): the cache's reuse. */
  cacheRead: number;
  prompt: number;
  /** What the trials' session records say (`recordFigures`), summed; absent when no trial's record could be read. */
  records?: RecordFigures & { sessions: number };
};

const tokenSum = (t: Trial["tokens"]) => t.input + t.output + t.cacheRead + t.cacheWrite;

/**
 * What a session record says of how its tools were used (milestone 7B, ticket 05: the tool-interface comparison):
 * the characters of the tool definitions every request carries (`session_start.tools`, as JSON), the tool calls
 * and their arguments' characters, the calls whose result was an error, the errors the model followed by calling
 * the same tool again (for `use_tool` and `file`, the tool that acted), and the requests retried after a failure.
 */
export type RecordFigures = { definitionChars: number; toolCalls: number; argumentChars: number; toolErrors: number; retriedCalls: number; requestRetries: number };

export function recordFigures(events: readonly SessionEvent[]): RecordFigures {
  const start = events.find((event) => event.type === "session_start");
  const figures: RecordFigures = { definitionChars: JSON.stringify(start?.tools ?? []).length, toolCalls: 0, argumentChars: 0, toolErrors: 0, retriedCalls: 0, requestRetries: 0 };
  const generated = new Map<string, unknown>();
  const acting = new Map<string, string>();
  let lastError: string | undefined;
  for (const event of events) {
    if (event.type === "assistant_message") {
      const parts = (event.message as { content?: unknown })?.content;
      if (Array.isArray(parts)) for (const part of parts) if (part?.type === "toolCall") generated.set(part.id, part.arguments);
    }
    if (event.type === "request_retry" && event.waitFrom !== "renewed-token") figures.requestRetries++;
    if (event.type === "tool_call") {
      figures.toolCalls++;
      figures.argumentChars += JSON.stringify(generated.get(String(event.toolCallId)) ?? event.arguments ?? {}).length;
      const via = typeof event.inner === "string" ? asOp(event.inner, (event.arguments as { arguments?: unknown } | undefined)?.arguments) : asOp(String(event.name), event.arguments);
      acting.set(String(event.toolCallId), via.name);
      if (lastError !== undefined && lastError === via.name) figures.retriedCalls++;
      lastError = undefined;
    }
    if (event.type === "tool_result") {
      const message = event.message as { toolCallId?: unknown; isError?: unknown } | undefined;
      if (message?.isError === true) {
        figures.toolErrors++;
        lastError = acting.get(String(message.toolCallId));
      }
    }
  }
  return figures;
}

/** A trial's record figures; undefined when it has no record or the record cannot be read. */
function trialRecordFigures(trial: Trial): RecordFigures | undefined {
  if (!trial.record || !existsSync(trial.record)) return undefined;
  try {
    return recordFigures(readRecord(trial.record, () => {}));
  } catch {
    return undefined;
  }
}

export function figuresOf(trials: readonly Trial[]): Figures {
  const outcomes = Object.fromEntries(TRIAL_OUTCOMES.map((o) => [o, 0])) as Record<TrialOutcome, number>;
  const cost: CostSplit[] = [];
  const unpriced: string[] = [];
  let tokens = 0;
  let requests = 0;
  let cacheRead = 0;
  let prompt = 0;
  let records: Figures["records"];
  for (const t of trials) {
    outcomes[t.outcome]++;
    tokens += tokenSum(t.tokens);
    requests += t.requests;
    cacheRead += t.tokens.cacheRead;
    prompt += t.tokens.input + t.tokens.cacheRead + t.tokens.cacheWrite;
    const recorded = trialRecordFigures(t);
    if (recorded) {
      records ??= { sessions: 0, definitionChars: 0, toolCalls: 0, argumentChars: 0, toolErrors: 0, retriedCalls: 0, requestRetries: 0 };
      records.sessions++;
      for (const key of Object.keys(recorded) as (keyof RecordFigures)[]) records[key] += recorded[key];
    }
    for (const split of t.cost) addSplit(cost, split);
    for (const p of t.unpriced) if (!unpriced.includes(p)) unpriced.push(p);
  }
  const times = trials.map((t) => t.durationMs).sort((x, y) => x - y);
  const mid = Math.floor(times.length / 2);
  const medianMs = times.length === 0 ? undefined : times.length % 2 ? times[mid]! : (times[mid - 1]! + times[mid]!) / 2;
  return { trials: trials.length, outcomes, ...(medianMs !== undefined ? { medianMs } : {}), tokens, cost, unpriced, requests, cacheRead, prompt, ...(records ? { records } : {}) };
}

// --- Words -------------------------------------------------------------------

export const OUTCOME_WORDS: Record<TrialOutcome, string> = {
  completed: "completed",
  failed: "failed",
  "false-claim": "false claim",
  regression: "regression",
  timeout: "timeout",
  error: "error",
};

/** Text safe in Markdown: its punctuation escaped, so a name or a reason shows as it is. */
const esc = (text: string) => text.replace(/[\\`*_[\]<>|#]/g, (c) => `\\${c}`).replace(/\r?\n/g, " ");

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const count = (n: number) => Math.round(n).toLocaleString("en-US");
const pct = (part: number, whole: number) => (whole === 0 ? 0 : (part / whole) * 100);
const rateWords = (f: Figures) => (f.trials === 0 ? "none run" : `${f.outcomes.completed} of ${f.trials} (${pct(f.outcomes.completed, f.trials).toFixed(0)}%)`);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** A signed change, with the relative change when the old figure is not zero. */
function change(a: number | undefined, b: number | undefined, words: (n: number) => string): string {
  if (a === undefined || b === undefined) return "";
  const d = b - a;
  // A change too small to show in the figure's own words is none.
  if (Math.abs(d) < 1e-12 || words(Math.abs(d)) === words(0)) return "same";
  const sign = d > 0 ? "+" : "−";
  const rel = a !== 0 ? ` (${sign}${Math.abs((d / a) * 100).toFixed(0)}%)` : "";
  return `${sign}${words(Math.abs(d))}${rel}`;
}

/** The change in completion rate, in percentage points. */
function pointsChange(a: Figures, b: Figures): string {
  if (a.trials === 0 || b.trials === 0) return "";
  const d = pct(b.outcomes.completed, b.trials) - pct(a.outcomes.completed, a.trials);
  if (Math.abs(d) < 0.05) return "same";
  return `${d > 0 ? "+" : "−"}${Math.abs(d).toFixed(0)} points`;
}

type CostGroup = Pick<CostSplit, "provider" | "unit" | "notional">;
const costKey = (c: CostGroup) => `${c.provider}\u0000${c.unit}\u0000${c.notional ? 1 : 0}`;

/** The cost groups of either side: one row each, never added across. */
function costGroups(...all: Figures[]): CostGroup[] {
  const seen = new Map<string, CostGroup>();
  for (const f of all) for (const c of f.cost) seen.set(costKey(c), { provider: c.provider, unit: c.unit, ...(c.notional ? { notional: true as const } : {}) });
  return [...seen.values()];
}

const amountOf = (f: Figures, key: string) => f.cost.find((c) => costKey(c) === key)?.amount ?? 0;
const costAmount = (amount: number, group: CostGroup) => costWords({ amount, unit: group.unit, ...(group.notional ? { notional: true as const } : {}) });

type Row = [string, string, string, string];

/**
 * The rows comparing two sets of figures: completion, each other outcome (unless `counts` is false,
 * as for one task, whose outcomes are listed), time, tokens and cost, with "per completed task".
 */
function figureRows(a: Figures, b: Figures, counts = true): Row[] {
  const rows: Row[] = [["Completion rate", rateWords(a), rateWords(b), pointsChange(a, b)]];
  for (const o of TRIAL_OUTCOMES) {
    if (o === "completed" || !counts) continue;
    rows.push([cap(OUTCOME_WORDS[o]), String(a.outcomes[o]), String(b.outcomes[o]), change(a.outcomes[o], b.outcomes[o], String)]);
  }
  rows.push(["Median time", a.medianMs === undefined ? "" : seconds(a.medianMs), b.medianMs === undefined ? "" : seconds(b.medianMs), change(a.medianMs, b.medianMs, seconds)]);
  rows.push(["Tokens", count(a.tokens), count(b.tokens), change(a.tokens, b.tokens, count)]);
  const perDone = (f: Figures, n: number) => (f.outcomes.completed > 0 ? n / f.outcomes.completed : undefined);
  const none = "none completed";
  const tpa = perDone(a, a.tokens);
  const tpb = perDone(b, b.tokens);
  rows.push(["Tokens per completed task", tpa === undefined ? none : count(tpa), tpb === undefined ? none : count(tpb), change(tpa, tpb, count)]);
  for (const group of costGroups(a, b)) {
    const key = costKey(group);
    const what = `${group.provider}, ${group.unit}${group.notional ? ", notional" : ""}`;
    const words = (n: number) => costAmount(n, group);
    const ca = amountOf(a, key);
    const cb = amountOf(b, key);
    rows.push([`Cost (${what})`, words(ca), words(cb), change(ca, cb, words)]);
    const pa = perDone(a, ca);
    const pb = perDone(b, cb);
    rows.push([`Cost per completed task (${what})`, pa === undefined ? none : words(pa), pb === undefined ? none : words(pb), change(pa, pb, words)]);
  }
  if (a.unpriced.length + b.unpriced.length > 0) rows.push(["Turns at unknown prices (in no cost above)", a.unpriced.join(", "), b.unpriced.join(", "), ""]);
  rows.push(...usageRows(a, b));
  return rows;
}

/**
 * How the tokens were spent (milestone 7B, ticket 05): requests, the cache's reuse as recorded, and from the
 * trials' session records the tool definitions' size, the calls, their arguments, errors and retries.
 */
function usageRows(a: Figures, b: Figures): Row[] {
  const share = (f: Figures) => (f.prompt === 0 ? undefined : (f.cacheRead / f.prompt) * 100);
  const percent = (n: number) => `${n.toFixed(0)}%`;
  const rows: Row[] = [
    ["Requests", count(a.requests), count(b.requests), change(a.requests, b.requests, count)],
    ["Cache read tokens", count(a.cacheRead), count(b.cacheRead), change(a.cacheRead, b.cacheRead, count)],
  ];
  const sa = share(a);
  const sb = share(b);
  rows.push(["Prompt tokens read from cache", sa === undefined ? "" : percent(sa), sb === undefined ? "" : percent(sb), sa === undefined || sb === undefined ? "" : change(sa, sb, (n) => `${n.toFixed(0)} points`).replace(/ \([^)]*\)$/, "")]);
  if (!a.records && !b.records) return rows;
  const per = (f: Figures) => (f.records && f.records.sessions > 0 ? f.records.definitionChars / f.records.sessions : undefined);
  const da = per(a);
  const db = per(b);
  const definitions = (n: number) => `${count(n)} (about ${count(countTokensLocally(n))} tokens)`;
  rows.push(["Tool definitions per request (characters)", da === undefined ? "" : definitions(da), db === undefined ? "" : definitions(db), change(da, db, count)]);
  const recorded = (key: keyof RecordFigures, label: string, words: (n: number) => string = count) => {
    const x = a.records?.[key];
    const y = b.records?.[key];
    rows.push([label, x === undefined ? "" : words(x), y === undefined ? "" : words(y), change(x, y, count)]);
  };
  recorded("toolCalls", "Tool calls");
  recorded("argumentChars", "Tool call arguments (characters)", (n) => `${count(n)} (about ${count(countTokensLocally(n))} tokens)`);
  recorded("toolErrors", "Tool errors");
  recorded("retriedCalls", "Tool calls retried after an error");
  recorded("requestRetries", "Requests retried");
  return rows;
}

const table = (head: string[], rows: string[][]): string[] => [`| ${head.join(" | ")} |`, `|${head.map(() => " --- ").join("|")}|`, ...rows.map((r) => `| ${r.join(" | ")} |`)];

const outcomeList = (trials: readonly Trial[]) => (trials.length === 0 ? "none" : trials.map((t) => OUTCOME_WORDS[t.outcome]).join(", "));

/** One trial on one line: outcome, why, figures, and its record linked. */
function trialLine(side: string, trial: Trial, link: (trial: Trial) => string | undefined): string {
  const costText = figuresCostWords(trial);
  const cost = costText ? `; ${costText}` : "";
  const target = trial.sessionId ? link(trial) : undefined;
  const record = trial.sessionId ? (target ? `[${trial.sessionId}](<${target}>)` : `\`${trial.sessionId}\``) : "no session";
  return `- ${side} #${trial.trial}: **${OUTCOME_WORDS[trial.outcome]}** (${esc(trial.why)}); ${seconds(trial.durationMs)}; ${count(tokenSum(trial.tokens))} tokens${cost}; record ${record}`;
}

const runName = (run: RunFile) => `\`${run.id}\`${run.label ? ` (${esc(run.label)})` : ""}`;
/** A path as code, so its backslashes show as they are; Windows paths hold no backquote or bar. */
const codePath = (path: string) => `\`${path}\``;
const defaultLink = (trial: Trial) => (trial.record ? pathToFileURL(trial.record).href : undefined);

/** A run's `--set` overrides in words: `code.enabled=false`, or "none". */
const overridesWords = (run: RunFile) => {
  const entries = Object.entries(run.settings.overrides ?? {});
  return entries.length === 0 ? "none" : entries.map(([key, value]) => `${esc(key)}=${esc(JSON.stringify(value))}`).join(", ");
};

/**
 * The comparison of a baseline run and a candidate run, as Markdown. Throws
 * `CompareError` for runs of different suites unless `options.any`.
 */
export function compareRuns(baseline: LoadedRun, candidate: LoadedRun, options: CompareOptions = {}): string {
  const a = baseline.run;
  const b = candidate.run;
  const oneSuite = sameSuite(a.suite, b.suite);
  if (!options.any && !oneSuite) throw new CompareError(`the runs are of different suites (${a.suite} and ${b.suite}); --any compares them anyway`);
  const link = options.link ?? defaultLink;
  const linkFile = options.linkFile ?? ((path: string) => pathToFileURL(path).href);
  const fileLink = (path: string) => {
    const target = linkFile(path);
    return target ? `[${codePath(path)}](<${target}>)` : codePath(path);
  };
  const { pairs, onlyA, onlyB } = matchTasks(a, b);
  const same = pairs.filter((p) => !p.changed);
  const out: string[] = [];

  out.push(`# Evaluation comparison: ${esc(a.label ?? a.id)} → ${esc(b.label ?? b.id)}`, "");
  out.push(
    ...table(
      ["", "Baseline", "Candidate"],
      [
        ["Run", runName(a), runName(b)],
        ["Model", `${esc(a.provider)}/${esc(a.model)}`, `${esc(b.provider)}/${esc(b.model)}`],
        ["Harness", `${esc(a.harness.version)} (${esc(a.harness.commit)})`, `${esc(b.harness.version)} (${esc(b.harness.commit)})`],
        ["Started", a.startedAt, b.startedAt],
        ["Trials per task", String(a.settings.trials), String(b.settings.trials)],
        ...(a.settings.overrides || b.settings.overrides ? [["Settings set", overridesWords(a), overridesWords(b)]] : []),
        ["Suite", codePath(a.suite), codePath(b.suite)],
        ["run.json", fileLink(baseline.path), fileLink(candidate.path)],
      ],
    ),
    "",
  );
  const captures = [...a.trials, ...b.trials];
  if (captures.some(t => t.accounting?.workers)) out.push("> Usage includes worker sessions. Tool and retry statistics from the linked records describe chiefs only.", "");
  if (captures.some(t => !t.accounting?.complete)) out.push("> Some trials have incomplete or legacy usage accounting. Do not infer savings from these totals.", "");
  if (!oneSuite) out.push("> The runs are of different suites: only tasks with the same name or the same `task.json` are compared.", "");

  // The total: over the tasks both runs ran unchanged.
  out.push("## Total", "");
  const changed = pairs.filter((p) => p.changed);
  const notes: string[] = [];
  if (changed.length > 0) notes.push(`${changed.length} changed (${changed.map((p) => esc(p.name)).join(", ")})`);
  if (onlyA.length > 0) notes.push(`${onlyA.length} only in the baseline (${onlyA.map((t) => esc(t.name)).join(", ")})`);
  if (onlyB.length > 0) notes.push(`${onlyB.length} only in the candidate (${onlyB.map((t) => esc(t.name)).join(", ")})`);
  out.push(`Over the ${same.length} ${same.length === 1 ? "task" : "tasks"} both runs ran unchanged${notes.length > 0 ? `; left out: ${notes.join("; ")}` : ""}.`, "");
  out.push(...table(["", "Baseline", "Candidate", "Change"], figureRows(figuresOf(same.flatMap((p) => p.a)), figuresOf(same.flatMap((p) => p.b)))), "");

  // Per task: a line each, then each task's figures and trials.
  out.push("## Per task", "");
  const overview: string[][] = [];
  for (const p of pairs) {
    const fa = figuresOf(p.a);
    const fb = figuresOf(p.b);
    const points = pointsChange(fa, fb);
    overview.push([esc(p.name), outcomeList(p.a), outcomeList(p.b), p.changed ? "task changed" : `${rateWords(fa)} → ${rateWords(fb)}${points && points !== "same" ? ` (${points})` : ""}`]);
  }
  for (const t of onlyA) overview.push([esc(t.name), outcomeList(t.trials), "not run", "only in the baseline"]);
  for (const t of onlyB) overview.push([esc(t.name), "not run", outcomeList(t.trials), "only in the candidate"]);
  out.push(...table(["Task", "Baseline", "Candidate", "Completion"], overview), "");

  for (const p of pairs) {
    out.push(`### ${esc(p.name)}${p.changed ? " (task changed)" : ""}`, "");
    if (p.was) out.push(`Named ${esc(p.was)} in the baseline, with the same \`task.json\`.`, "");
    if (p.changed) out.push(`Task changed: its \`task.json\` differs between the runs (${p.hashA.slice(0, 12)} → ${p.hashB.slice(0, 12)}), so its figures are not compared and not in the total.`, "");
    const rows = figureRows(figuresOf(p.a), figuresOf(p.b), false).map((r): Row => (p.changed ? [r[0], r[1], r[2], ""] : r));
    out.push(...table(["", "Baseline", "Candidate", "Change"], [["Outcomes", outcomeList(p.a), outcomeList(p.b), ""], ...rows]), "");
    for (const t of p.a) out.push(trialLine("Baseline", t, link));
    for (const t of p.b) out.push(trialLine("Candidate", t, link));
    out.push("");
  }
  for (const [side, tasks] of [["Baseline", onlyA], ["Candidate", onlyB]] as const) {
    for (const t of tasks) {
      out.push(`### ${esc(t.name)} (only in the ${side.toLowerCase()})`, "");
      for (const trial of t.trials) out.push(trialLine(side, trial, link));
      out.push("");
    }
  }
  return out.join("\n").replace(/\n+$/, "\n");
}
