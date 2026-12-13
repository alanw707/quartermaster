import { existsSync } from "node:fs";
import { relative } from "node:path";
import { readRecord } from "../record.ts";
import { decideAdoption, type AdoptionResult, type LiveSide } from "./adoption.ts";
import { CHANGES, changeOfRun, setWords, type Change } from "./changes.ts";
import { compareRuns, figuresOf, matchTasks, type LoadedRun } from "./compare.ts";
import { costWords, type CostSplit } from "./outcome.ts";
import { estimateChanges, type ChangeEstimate } from "./replay-estimates.ts";
import type { RunFile, Trial } from "./run.ts";

/**
 * `qm eval report` (milestone 7B, ticket 06): the before/after report. For each change in `CHANGES` (and any run
 * whose settings no change has): its replay estimate over the baseline's recorded sessions, its live run against
 * the baseline (pass rate, cost per verified task, tokens, errors, permissions), the adoption decision by
 * `decideAdoption`, and `qm eval compare`'s side-by-side. Pure but for reading the runs' records.
 */

export class ReportError extends Error {}

export const DEFAULT_MIN_TRIALS = 3;

export type ReportOptions = {
  baseline: LoadedRun;
  /** The changes' live runs, each found by its `--set` overrides. */
  runs?: LoadedRun[];
  /** Replay estimates over the baseline's records; made here when `estimate` is true and none are given. */
  estimates?: ChangeEstimate[];
  estimate?: boolean;
  /** Trials per task a decision needs on each side. Default 3. */
  minTrials?: number;
  changes?: readonly Change[];
  /** When the report was made; default now. */
  generatedAt?: string;
  /** The suite and model the next-steps commands name; default the baseline's. */
  suite?: string;
  model?: string;
  /** Passed to `compareRuns` for its links. */
  link?: (trial: Trial) => string | undefined;
  linkFile?: (path: string) => string | undefined;
  /** How a path is shown; default as it is. */
  showPath?: (path: string) => string;
  /** Markdown lines put after the title: where the figures come from, when the report says more than the runs do. */
  preface?: string[];
};

/** Text safe in Markdown. */
const esc = (text: string) => text.replace(/[\\`*_[\]<>|#]/g, (c) => `\\${c}`).replace(/\r?\n/g, " ");
const count = (n: number) => Math.round(n).toLocaleString("en-US");
const pct = (part: number, whole: number) => (whole === 0 ? "" : `${((part / whole) * 100).toFixed(0)}%`);
const table = (head: string[], rows: string[][]): string[] => [`| ${head.join(" | ")} |`, `|${head.map(() => " --- ").join("|")}|`, ...rows.map((r) => `| ${r.join(" | ")} |`)];
const code = (text: string) => `\`${text}\``;

/** A signed saving: "−1,234 (−12%)", or "+56 (+3%)" when it grew. */
function saving(before: number, after: number): string {
  const d = after - before;
  if (d === 0) return "same";
  return `${d < 0 ? "−" : "+"}${count(Math.abs(d))}${before ? ` (${d < 0 ? "−" : "+"}${Math.abs((d / before) * 100).toFixed(1)}%)` : ""}`;
}

/** What a trial's record says about permissions and tool errors. */
type Activity = { summaries: number; masks: number; histories: number; searches: number };
type RecordFacts = Activity & { level?: string; denied: number; toolErrors: number };

function recordFacts(trial: Trial): RecordFacts | undefined {
  if (!trial.record || !existsSync(trial.record)) return undefined;
  let invalid = false;
  let events;
  try {
    events = readRecord(trial.record, () => { invalid = true; });
  } catch {
    return undefined;
  }
  if (invalid) return undefined;
  const start = events.find((e) => e.type === "session_start");
  return {
    ...(typeof start?.permissionLevel === "string" ? { level: start.permissionLevel } : {}),
    summaries: events.filter(e => e.type === "tool_result" && (e.message as { details?: { summary?: unknown } } | undefined)?.details?.summary).length,
    masks: events.filter(e => e.type === "context_masked").length,
    histories: events.filter(e => e.type === "history_summarised").length,
    searches: events.filter(e => e.type === "tool_call" && (e.name === "result_search" || e.inner === "result_search")).length,
    denied: events.filter((e) => e.type === "permission" && e.decision === "denied").length,
    toolErrors: events.filter((e) => e.type === "tool_result" && (e.message as { isError?: boolean } | undefined)?.isError === true).length,
  };
}

/** The figures of one side of a live comparison. */
type SideFigures = LiveSide & Activity & {
  tokens: number;
  cost: CostSplit[];
  unpriced: string[];
  errors: number;
  timeouts: number;
  toolErrors: number;
  denied: number;
  levels: string[];
  /** Trials whose record could not be read. */
  unread: number;
  missingCost: number;
};

function sideFigures(groups: Trial[][]): SideFigures {
  const trials = groups.flat();
  const f = figuresOf(trials);
  const facts = trials.map(recordFacts);
  const levels = [...new Set(facts.flatMap((x) => (x?.level ? [x.level] : [])))].sort();
  return {
    summaries: facts.reduce((n, x) => n + (x?.summaries ?? 0), 0),
    masks: facts.reduce((n, x) => n + (x?.masks ?? 0), 0),
    histories: facts.reduce((n, x) => n + (x?.histories ?? 0), 0),
    searches: facts.reduce((n, x) => n + (x?.searches ?? 0), 0),
    trials: f.trials,
    verified: f.outcomes.completed,
    minTrialsPerTask: groups.length === 0 ? 0 : Math.min(...groups.map((g) => g.length)),
    tokens: f.tokens,
    cost: f.cost,
    unpriced: f.unpriced,
    errors: f.outcomes.error,
    timeouts: f.outcomes.timeout,
    toolErrors: facts.reduce((s, x) => s + (x?.toolErrors ?? 0), 0),
    denied: facts.reduce((s, x) => s + (x?.denied ?? 0), 0),
    levels,
    unread: facts.filter((x) => !x?.level).length,
    missingCost: trials.filter((t) => !t.cost.length || t.cost.some((c) => !Number.isFinite(c.amount) || c.amount < 0)).length,
  };
}

const groupKey = (c: Pick<CostSplit, "provider" | "unit" | "notional">) => `${c.provider}/${c.unit}${c.notional ? " (notional)" : ""}`;

/** The one cost unit both sides share, and the problems when there is not exactly one. */
function costUnit(a: SideFigures, b: SideFigures): { unit?: Pick<CostSplit, "provider" | "unit" | "notional">; problems: string[] } {
  const problems: string[] = [];
  if (a.missingCost || b.missingCost) problems.push("missing or invalid trial cost");
  const unpriced = [...new Set([...a.unpriced, ...b.unpriced])];
  if (unpriced.length > 0) problems.push(`no price for ${unpriced.join(", ")}`);
  const keys = [...new Set([...a.cost, ...b.cost].map(groupKey))];
  if (keys.length === 0) problems.push("no cost recorded");
  else if (keys.length > 1) problems.push(`the cost is in more than one unit (${keys.join(", ")})`);
  const unit = keys.length === 1 ? [...a.cost, ...b.cost][0] : undefined;
  return { ...(unit && problems.length === 0 ? { unit: { provider: unit.provider, unit: unit.unit, ...(unit.notional ? { notional: true as const } : {}) } } : {}), problems };
}

/** A change's live comparison: the figures of both sides over the tasks both ran unchanged, and what differs. */
type Live = {
  run: LoadedRun;
  baseline: SideFigures;
  candidate: SideFigures;
  tasks: number;
  leftOut: string[];
  unit?: Pick<CostSplit, "provider" | "unit" | "notional">;
  costProblems: string[];
  permissionChanges: string[];
  comparisonProblems: string[];
  sameModel: boolean;
  sameHarness: boolean;
};

function liveComparison(baseline: LoadedRun, candidate: LoadedRun): Live {
  const { pairs, onlyA, onlyB } = matchTasks(baseline.run, candidate.run);
  const same = pairs.filter((p) => !p.changed);
  const a = sideFigures(same.map((p) => p.a));
  const b = sideFigures(same.map((p) => p.b));
  const { unit, problems } = costUnit(a, b);
  if (unit) {
    const amount = (side: SideFigures) => side.cost.find((c) => groupKey(c) === groupKey(unit))?.amount ?? 0;
    if (a.verified > 0) a.costPerVerified = amount(a) / a.verified;
    if (b.verified > 0) b.costPerVerified = amount(b) / b.verified;
  }
  const permissionChanges: string[] = [];
  const touched = Object.keys(candidate.run.settings.overrides ?? {}).filter((key) => /^permission/i.test(key));
  if (touched.length > 0) permissionChanges.push(`the run sets ${touched.join(", ")}`);
  if (baseline.run.settings.permissionLevel !== candidate.run.settings.permissionLevel) {
    permissionChanges.push(`the runs' permission levels differ (${baseline.run.settings.permissionLevel}, ${candidate.run.settings.permissionLevel})`);
  }
  if (a.levels.join() !== b.levels.join()) permissionChanges.push(`the sessions ran at ${a.levels.join(", ") || "no recorded level"} and ${b.levels.join(", ") || "no recorded level"}`);
  if (b.trials > 0 && a.trials > 0 && b.denied / b.trials > a.denied / a.trials) permissionChanges.push(`more calls denied: ${a.denied} in ${a.trials} trials, ${b.denied} in ${b.trials}`);
  const leftOut = [
    ...pairs.filter((p) => p.changed).map((p) => `${p.name} (task changed)`),
    ...onlyA.map((t) => `${t.name} (only in the baseline)`),
    ...onlyB.map((t) => `${t.name} (only in the change's run)`),
  ];
  const comparisonProblems: string[] = [];
  if (!baseline.run.paid || !candidate.run.paid) comparisonProblems.push("a local run cannot establish live model performance");
  if (a.unread || b.unread) comparisonProblems.push("incomplete permission records");
  if (leftOut.length) comparisonProblems.push("the task sets differ");
  if (!baseline.run.endedAt || !candidate.run.endedAt || same.some(p => p.a.length !== baseline.run.settings.trials || p.b.length !== candidate.run.settings.trials)) comparisonProblems.push("incomplete run");
  return {
    comparisonProblems,
    run: candidate,
    baseline: a,
    candidate: b,
    tasks: same.length,
    leftOut,
    ...(unit ? { unit } : {}),
    costProblems: problems,
    permissionChanges,
    sameModel: baseline.run.provider === candidate.run.provider && baseline.run.model === candidate.run.model,
    sameHarness: !!baseline.run.harness.commit && !/^(unknown)$|-dirty$/.test(baseline.run.harness.commit) && baseline.run.harness.commit === candidate.run.harness.commit,
  };
}

/** One row of the report: a change, its estimate, its live comparison and the decision. */
type Row = { change: Change; estimate?: ChangeEstimate; live?: Live; result?: AdoptionResult };

function decide(row: Omit<Row, "result">, minTrials: number): AdoptionResult | undefined {
  if (row.change.pending || row.change.notMeasurable) return undefined;
  const { change, estimate, live } = row;
  const evidence =
    change.evidence === "none" ? ("not applicable" as const) : estimate ? { verified: estimate.verified, lost: change.evidence === "summary" ? estimate.lost : 0 } : undefined;
  const unit = live?.unit;
  // A one-turn control cannot show that disabling between-turn Handoffs helped.
  const comparisonProblems = [...(live?.comparisonProblems ?? [])];
  if (live && change.id === "history-full") comparisonProblems.push("the runner does not follow Handoffs, so this is a control");
  if (live && change.id === "history-summary" && !live.candidate.histories) comparisonProblems.push("no history summary was sent");
  if (live && change.id === "masking" && !live.candidate.masks) comparisonProblems.push("no tool output was masked");
  if (live && change.id === "summarisers" && !live.candidate.summaries) comparisonProblems.push("no tool output was summarised");
  return decideAdoption({
    ...(evidence ? { evidence } : {}),
    ...(live
      ? {
          live: {
            baseline: live.baseline,
            candidate: live.candidate,
            sameModel: live.sameModel,
            sameHarness: live.sameHarness,
            permissionChanges: live.permissionChanges,
            costProblems: live.costProblems,
            comparisonProblems,
            ...(unit ? { costWords: (amount: number) => comparisonCost(amount, unit) } : {}),
          },
        }
      : {}),
    minTrials,
  });
}

const runWords = (run: RunFile) => `${code(run.id)}${run.label ? ` (${esc(run.label)})` : ""}`;
const rateWords = (side: SideFigures) => (side.trials === 0 ? "none run" : `${side.verified} of ${side.trials} (${pct(side.verified, side.trials)})`);

// Per-task subscription estimates are often close to one cent. Preserve the
// difference on either side of that boundary when explaining a decision.
function comparisonCost(amount: number, unit: NonNullable<Live["unit"]>): string {
  if (unit.notional && unit.unit === "USD") return amount.toFixed(6) + " USD (notional)";
  return costWords({ amount, unit: unit.unit, ...(unit.notional ? { notional: true as const } : {}) });
}

function costPer(side: SideFigures, unit: Live["unit"]): string {
  if (!unit) return "";
  if (side.costPerVerified === undefined) return "none verified";
  return comparisonCost(side.costPerVerified, unit);
}

function estimateWords(estimate: ChangeEstimate | undefined, change: Change): string {
  if (change.pending) return "pending";
  if (!change.replay) return "none (live only)";
  if (!estimate) return "not made (--estimate)";
  if (estimate.trials.length === 0) return "no records";
  const flag = estimate.verified ? "" : ", not verified";
  return `${saving(estimate.total.recordedTokens, estimate.total.tokens)} tokens${flag}`;
}

/** `compareRuns`' Markdown, its headings two levels down, to sit under a change's section. */
const demoted = (markdown: string) => markdown.replace(/^(#{1,4}) /gm, (_, hashes: string) => `${hashes}## `);

/** The report, as Markdown. `ReportError` when two runs are of one change, or a run is not of the baseline's suite. */
export function buildReport(options: ReportOptions): string {
  const changes = options.changes ?? CHANGES;
  const minTrials = options.minTrials ?? DEFAULT_MIN_TRIALS;
  const base = options.baseline;
  const show = options.showPath ?? ((p: string) => p);
  if (changeOfRun(base.run, changes) !== "baseline") throw new ReportError(`the baseline ${base.run.id} sets settings (${JSON.stringify(base.run.settings.overrides)}): a baseline sets none`);
  const estimates = options.estimates ?? (options.estimate ? estimateChanges(base.run, changes) : []);

  // Each run is a change's, by its overrides; a run whose overrides no change has is a change of its own.
  const live = new Map<string, LoadedRun>();
  const extra: Change[] = [];
  for (const loaded of options.runs ?? []) {
    let change = changeOfRun(loaded.run, changes);
    if (change === "baseline") throw new ReportError(`${loaded.run.id} sets no settings: it is a baseline, and the report takes one, first`);
    if (change === undefined) {
      const set = loaded.run.settings.overrides ?? {};
      change = { id: Object.entries(set).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(", "), title: "Settings no change in the table has", set, evidence: "summary" };
      extra.push(change);
    }
    if (live.has(change.id)) throw new ReportError(`two runs of ${change.id} (${live.get(change.id)!.run.id} and ${loaded.run.id}): give one`);
    live.set(change.id, loaded);
  }
  const rows: Row[] = [...changes, ...extra].map((change) => {
    const loaded = live.get(change.id);
    const partial = {
      change,
      ...(estimates.find((e) => e.change === change.id) ? { estimate: estimates.find((e) => e.change === change.id)! } : {}),
      ...(loaded && !change.pending && !change.notMeasurable ? { live: liveComparison(base, loaded) } : {}),
    };
    const result = decide(partial, minTrials);
    return { ...partial, ...(result ? { result } : {}) };
  });

  const all = [base, ...(options.runs ?? [])];
  const out: string[] = [];
  out.push("# Token efficiency: before and after", "");
  if (all.every((r) => !r.run.paid)) {
    out.push(
      "> **None of these runs was paid for: their provider is on this machine** (the fake provider the tests use, or a local model). " +
        "Their figures prove that the tasks, the replay estimates and the report work; they say nothing about the changes. " +
        "The decisions below are what the rule makes of them. The live runs on a real model are the next step: see the end.",
      "",
    );
  }
  if (options.preface) out.push(...options.preface, "");
  out.push(
    `Made by \`qm eval report\` on ${options.generatedAt ?? new Date().toISOString()}, over ${all.length} ${all.length === 1 ? "run" : "runs"} of ${code(show(base.run.suite))}.`,
    "",
    "**The rule.** A change is adopted only if the cost per verified task falls with the pass rate unchanged or better, " +
      "no evidence lost and no permission changed, on live runs of one model and one harness revision with at least " +
      `${minTrials} trials of each task on each side. Evidence lost or a permission changed is against a change on any number of trials. ` +
      "Replay estimates come first: what a change would have saved on the baseline's recorded sessions, and whether the evidence survives it.",
    "",
  );
  out.push("## Runs", "");
  out.push(
    ...table(
      ["Run", "Change", "Model", "Harness", "Trials per task", "Provider location", "run.json"],
      all.map((r) => {
        const change = changeOfRun(r.run, changes);
        const id = change === "baseline" ? "baseline" : (change?.id ?? [...live.entries()].find(([, l]) => l === r)?.[0] ?? "");
        return [runWords(r.run), esc(id), `${esc(r.run.provider)}/${esc(r.run.model)}`, `${esc(r.run.harness.version)} (${esc(r.run.harness.commit)})`, String(r.run.settings.trials), r.run.paid ? "remote" : "local", code(show(r.path))];
      }),
    ),
    "",
  );

  out.push("## Decisions", "");
  out.push(
    ...table(
      ["Change", "Switched on by", "Replay estimate", "Live run", "Pass rate", "Cost per verified task", "Decision"],
      rows.map(({ change, estimate, live: l, result }) => [
        esc(change.title),
        change.notMeasurable ? "" : code(setWords(change)),
        change.notMeasurable ? "" : estimateWords(estimate, change),
        change.notMeasurable ? "" : change.pending ? "pending" : l ? runWords(l.run.run) : "not yet",
        l ? `${rateWords(l.baseline)} → ${rateWords(l.candidate)}` : "",
        l ? `${costPer(l.baseline, l.unit)} → ${costPer(l.candidate, l.unit)}` : "",
        result ? `**${result.decision}**` : change.notMeasurable ? "not measurable by this runner" : "pending",
      ]),
    ),
    "",
  );

  for (const { change, estimate, live: l, result } of rows) {
    out.push(`## ${esc(change.title)}`, "");
    if (change.notMeasurable) {
      out.push(`Not measurable by this runner: ${change.notMeasurable}.`, "");
      continue;
    }
    if (change.pending) {
      out.push(`Pending: ${change.pending}.`, "", `- Live: ${code(`qm eval run <suite> ${setWords(change)}`)}`);
      out.push(`- Replay: ${change.replayFlags ? code(`qm replay <session> ${change.replayFlags}`) : (change.noReplay ?? "none")}`, "");
      continue;
    }
    out.push(`- Switched on by ${code(setWords(change))}.`);
    out.push(`- Replay estimate: ${change.replay ? `${code(`qm replay <session> ${change.replayFlags}`)}${change.replay.contextCap !== undefined ? `, with the recorded context limit capped at ${change.replay.contextCap} as \`contextCap\` caps it live (\`qm replay\` has no flag for that, and measures against the whole limit)` : ""}` : `none: ${change.noReplay ?? "replay cannot estimate it"}`}.`);
    const evidenceWords = {
      summary: "every failing test and compiler error a recorded result showed is still shown with the change, and replay verifies",
      reference: "what the change leaves out of the context stays one call away, by a reference to its stored output, and replay verifies",
      none: "it takes nothing out of a tool result",
    }[change.evidence];
    out.push(`- No evidence lost means: ${evidenceWords}.`, "");

    if (change.replay) {
      out.push("### Replay estimate", "");
      if (!estimate) out.push("Not made: `--estimate` makes it, over the baseline's recorded sessions.", "");
      else {
        const rowsE = estimate.trials.map((t) => [
          esc(t.task),
          String(t.trial),
          code(t.sessionId),
          count(t.recordedTokens),
          count(t.tokens),
          saving(t.recordedTokens, t.tokens),
          t.verified ? "yes" : `no: ${esc(t.problems.join("; "))}`,
          ...(change.replay?.mask ? [t.masking ? (t.masking.limit === null ? "no limit recorded" : String(t.masking.batches)) : ""] : []),
          ...(change.replay?.summarise ? [t.summaries?.limit == null ? "no limit recorded" : String(t.summaries.batches)] : []),
          change.evidence === "summary" ? (t.lost.length === 0 ? "none" : esc(t.lost.map((x) => x.item).join("; "))) : "n/a",
        ]);
        const head = ["Task", "Trial", "Session", "Tokens sent (≈)", "With the change (≈)", "Difference", "Verified", ...(change.replay.mask ? ["Masking batches"] : []), ...(change.replay.summarise ? ["History summaries"] : []), "Evidence lost"];
        out.push(...table(head, rowsE), "");
        out.push(
          `In all, over ${estimate.trials.length} recorded ${estimate.trials.length === 1 ? "session" : "sessions"}: ≈ ${count(estimate.total.recordedTokens)} tokens sent, ≈ ${count(estimate.total.tokens)} with the change, ${saving(estimate.total.recordedTokens, estimate.total.tokens)}. ` +
            `${estimate.verified ? "Every record verifies." : "Not every record verifies: these figures cannot be trusted."}` +
            (change.evidence === "summary" ? ` Evidence lost: ${estimate.lost === 0 ? "none" : estimate.lost}.` : ""),
          "",
        );
        for (const s of estimate.skipped) out.push(`- Not replayed: ${esc(s.task)} #${s.trial}: ${esc(s.reason)}`);
        if (estimate.skipped.length > 0) out.push("");
      }
    }

    out.push("### Live run", "");
    if (!l) out.push(`None yet: ${code(`qm eval run <suite> ${setWords(change)} --label ${change.id}`)}, then give its run to the report.`, "");
    else {
      const per = (side: SideFigures) => (side.verified === 0 ? "none verified" : count(side.tokens / side.verified));
      const liveRows: string[][] = [
        ["Pass rate (verified)", rateWords(l.baseline), rateWords(l.candidate)],
        ["Cost per verified task", costPer(l.baseline, l.unit) || "not comparable", costPer(l.candidate, l.unit) || "not comparable"],
        ["Tokens", count(l.baseline.tokens), count(l.candidate.tokens)],
        ["Tokens per verified task", per(l.baseline), per(l.candidate)],
        ["Harness errors (trials)", String(l.baseline.errors), String(l.candidate.errors)],
        ["Timeouts (trials)", String(l.baseline.timeouts), String(l.candidate.timeouts)],
        ["Tool errors (results)", String(l.baseline.toolErrors), String(l.candidate.toolErrors)],
        ["Permission level (sessions)", l.baseline.levels.join(", ") || "not recorded", l.candidate.levels.join(", ") || "not recorded"],
        ["Tool outputs summarised", String(l.baseline.summaries), String(l.candidate.summaries)],
        ["Masking batches", String(l.baseline.masks), String(l.candidate.masks)],
        ["History summaries", String(l.baseline.histories), String(l.candidate.histories)],
        ["Stored output searches", String(l.baseline.searches), String(l.candidate.searches)],
        ["Calls denied", String(l.baseline.denied), String(l.candidate.denied)],
        ["Fewest trials of a task", String(l.baseline.minTrialsPerTask), String(l.candidate.minTrialsPerTask)],
      ];
      out.push(`Over the ${l.tasks} ${l.tasks === 1 ? "task" : "tasks"} both runs ran unchanged${l.leftOut.length > 0 ? `; left out: ${esc(l.leftOut.join(", "))}` : ""}.`, "");
      out.push(...table(["", "Baseline", "With the change"], liveRows), "");
      if (l.costProblems.length > 0) out.push(`The cost per verified task cannot be compared: ${esc(l.costProblems.join("; "))}.`, "");
      const unread = l.baseline.unread + l.candidate.unread;
      if (unread > 0) out.push(`${unread} trial record(s) could not be read: their tool errors and permissions are not counted.`, "");
    }

    if (result) {
      out.push(`### Decision: ${result.decision}`, "");
      for (const reason of result.reasons) out.push(`- ${esc(reason)}`);
      out.push("");
    }
    if (l) {
      out.push("<details><summary>The side-by-side (<code>qm eval compare</code>)</summary>", "");
      out.push(demoted(compareRuns(base, l.run, { any: true, ...(options.link ? { link: options.link } : {}), ...(options.linkFile ? { linkFile: options.linkFile } : {}) })).trimEnd(), "", "</details>", "");
    }
  }

  // The next step: the live runs, each change on the baseline's model and revision.
  const suite = options.suite ?? base.run.suite;
  const model = options.model ?? `${base.run.provider}/${base.run.model}`;
  const trials = Math.max(minTrials, base.run.settings.trials);
  out.push(all.every(r => r.run.paid) ? "## Reproduce the comparison" : "## Next: live runs", "");
  out.push(
    `On one model and one harness revision, ${trials} trials of each task, each change's run beside one baseline (remote runs may use subscription quota or incur charges). Then the report over them:`,
    "",
    "```",
    `qm eval run ${suite} --model ${model} --trials ${trials} --label baseline`,
  );
  for (const change of changes.filter((c) => !c.pending && !c.notMeasurable)) out.push(`qm eval run ${suite} --model ${model} --trials ${trials} --label ${change.id} ${setWords(change)}`);
  out.push(
    `qm eval report <baseline run> ${changes
      .filter((c) => !c.pending && !c.notMeasurable)
      .map((c) => `<${c.id} run>`)
      .join(" ")} --estimate --out .scratch/token-efficiency/report.md`,
    "```",
    "",
  );
  const pending = changes.filter((c) => c.pending);
  if (pending.length > 0) out.push(`Pending until they land: ${pending.map((c) => `${esc(c.title)} (${code(setWords(c))})`).join("; ")}. Each is a row of \`CHANGES\` in \`src/eval/changes.ts\`: drop its \`pending\` when it lands.`, "");
  return out.join("\n").replace(/\n+$/, "\n");
}

/** A path relative to `from` when it is inside it, else as it is: for a report kept in a repository. */
export function relativeTo(from: string): (path: string) => string {
  return (path: string) => {
    const rel = relative(from, path);
    return rel && !rel.startsWith("..") && !/^[a-zA-Z]:/.test(rel) ? rel.split("\\").join("/") : path;
  };
}
