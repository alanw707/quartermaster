import { comparisons } from "./estimates.ts";
import { parseArgs } from "node:util";
import { fail } from "../cli-fail.ts";
import { firstLines } from "../record.ts";
import { formatCost, groupCosts, sessionTotal, type Cost, type TurnUsage } from "../cost.ts";
import { indexedSession, recordPaths } from "../sessions.ts";

function empty(agent: string | null) {
  return { agent, jobs: 0, finished: 0, failed: 0, stopped: 0, incomplete: 0, refused: 0,
    accepted: 0, discarded: 0, undecided: 0, sentBack: 0, tokens: 0, elapsedMs: 0, timedJobs: 0,
    unpriced: 0, costs: [] as Cost[] };
}

// Older v7 indexes predate the lead flag. Read just their start record on
// demand, without invalidating cached spans or re-indexing large sessions.
const legacyLeads = new WeakMap<object, boolean>();
function isLead(path: string, index: ReturnType<typeof indexedSession>["index"]) {
  const start = index.facts.find(e => e.type === "session_start");
  if (!start) return false;
  if (typeof start.lead === "boolean") return start.lead;
  const known = legacyLeads.get(start);
  if (known !== undefined) return known;
  const header = JSON.parse(firstLines(path, 1)[0]!);
  if (header.type !== "session_start" || header.sessionId !== start.sessionId) throw Error("Session header changed");
  const lead = header.bot === "quartermaster";
  legacyLeads.set(start, lead);
  return lead;
}

/** Aggregate only compact index facts. A decision can live in a later chief session after handoff. */
export function agentReport(days: number | null = 30, now = Date.now(), paths = recordPaths()) {
  const since = days === null ? -Infinity : now - days * 86_400_000;
  const decisions = new Map<string, { seqTime: string; kind: "accepted" | "discarded" }>();
  const workers: ReturnType<typeof indexedSession>[] = [];
  const chiefs = new Map<string, ReturnType<typeof indexedSession>>();
  let skipped = 0, leadSessions = 0;
  const leadTurns: TurnUsage[] = [];
  for (const path of paths) {
    let record;
    try { record = indexedSession(path); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      skipped++;
      continue;
    }
    const { summary, index } = record;
    if (summary.brief) {
      if (days === null || Date.parse(summary.started ?? "") >= since) workers.push(record);
      continue;
    }
    chiefs.set(summary.id, record);
    const turns = index.facts.filter(e => e.type === "turn_usage" && (days === null || Date.parse(e.time) >= since));
    if (turns.length) {
      try {
        if (isLead(path, index)) {
          leadSessions++;
          for (const turn of turns) if (turn.tokens) leadTurns.push(turn as unknown as TurnUsage);
        }
      } catch { skipped++; }
    }
    for (const event of index.facts) {
      if (typeof event.workerId !== "string") continue;
      const kind = event.type === "worker_discarded" ? "discarded" : event.type === "worker_accepted" && event.applied ? "accepted" : null;
      if (kind && event.time >= (decisions.get(event.workerId)?.seqTime ?? "")) decisions.set(event.workerId, { seqTime: event.time, kind });
    }
  }
  const groups = new Map<string | null, ReturnType<typeof empty>>();
  for (const { summary, index } of workers) {
    const start = index.facts.find(e => e.type === "session_start");
    const agent = typeof start?.agentName === "string" ? start.agentName : null;
    const row = groups.get(agent) ?? empty(agent);
    groups.set(agent, row);
    row.jobs++;
    const reports = index.facts.filter(e => e.type === "worker_report");
    const last = reports.at(-1);
    if (!last) row.incomplete++;
    else if (last.failed) row.failed++;
    else if (last.stopped) row.stopped++;
    else row.finished++;
    row.refused += index.facts.filter(e => e.type === "permission").length;
    if (index.facts.find(e => e.type === "started_from")?.access === "write") {
      if (reports.length > 1) row.sentBack++;
      row[decisions.get(summary.id)?.kind ?? "undecided"]++;
    }
    const ms = Date.parse(summary.endedAt ?? last?.time ?? "") - Date.parse(summary.started ?? "");
    if (ms >= 0) { row.elapsedMs += ms; row.timedJobs++; }
    const { tokens, cost, costs } = summary.total;
    row.tokens += tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;
    if (!cost) row.unpriced++;
    row.costs.push(...(cost ? [cost] : costs ?? []));
  }
  const estimate = comparisons(workers, chiefs);
  const rows = [...groups.values()].map(row => {
    const costs = groupCosts(row.costs);
    const cost = costs.length === 1 && !row.unpriced ? costs[0] : undefined;
    return { ...row, costs, estimates: estimate(row.agent), tokensPerJob: row.tokens / row.jobs,
      msPerJob: row.timedJobs ? row.elapsedMs / row.timedJobs : null,
      costPerJob: cost ? { ...cost, amount: cost.amount / row.jobs, alsoIn: cost.alsoIn?.map(x => ({ ...x, amount: x.amount / row.jobs })) } : null };
  });
  const total = sessionTotal(leadTurns);
  const lead = { sessions: leadSessions, requests: leadTurns.reduce((n, t) => n + (t.requests ?? 0), 0),
    tokens: total.tokens.input + total.tokens.output + total.tokens.cacheRead + total.tokens.cacheWrite,
    costs: total.cost ? [total.cost] : total.costs ?? [],
    unpriced: Object.values(total.unknownTurns ?? {}).reduce((sum, count) => sum + count, 0) };
  return { days, skipped, rows, lead, method: "Estimates require 10 finished jobs with size data on each side. Tokens: four characters per token at unchanged request counts, including loaded skills and each chief list once. Cost: same usage at chief rates, including cache. Never add the two.", notice: "Agents get different work. These figures show trends, not proof." };
}

function tokenEstimate(n?: number): string {
  return n === undefined ? "—" : `${Math.abs(n)} ${n < 0 ? "extra" : "saved"}`;
}

function costEstimate(cost?: Cost | null): string {
  if (!cost) return "—";
  const amount = Math.abs(cost.amount);
  return `${formatCost({ ...cost, amount, alsoIn: cost.alsoIn?.map(c => ({ ...c, amount: Math.abs(c.amount) })) })} ${cost.amount < 0 ? "extra" : "saved"}`;
}

export function agentsCommand(args: string[]) {
  const { values } = parseArgs({ args, options: { all: { type: "boolean" }, days: { type: "string" }, json: { type: "boolean" } } });
  const days = Number(values.days ?? 30);
  if ((values.all && values.days !== undefined) || !Number.isSafeInteger(days) || days < 1) fail("usage: qm agents [--days <positive integer> | --all] [--json]");
  const report = agentReport(values.all ? null : days);
  if (values.json) return console.log(JSON.stringify(report));
  const { lead } = report;
  if (lead.sessions) console.log(["Quartermaster lead", lead.sessions + " sessions", lead.requests + " requests", lead.tokens + " tokens",
    ...lead.costs.map(c => formatCost(c)), ...(lead.unpriced ? [lead.unpriced + " unpriced turns"] : [])].join("\t"));
  if (!report.rows.length) return console.log("No worker jobs in this period.");
  console.log("Agent\tJobs\tFinished\tFailed\tStopped\tIncomplete\tRefused\tTokens/job\tCost/job\tSeconds/job\tAccepted\tSent back\tDiscarded\tUndecided\tEstimated tokens\tEstimated chief-model difference");
  for (const r of report.rows) console.log([r.agent ?? "Without agent", r.jobs, r.finished, r.failed, r.stopped, r.incomplete, r.refused,
    Math.round(r.tokensPerJob), r.costPerJob ? formatCost(r.costPerJob) : "—", r.msPerJob === null ? "—" : (r.msPerJob / 1000).toFixed(1),
    r.accepted, r.sentBack, r.discarded, r.undecided, tokenEstimate(r.estimates?.tokensNotSent), costEstimate(r.estimates?.chiefModelSavings)].join("\t"));
  console.log(report.method);
  console.log(report.notice);
}
