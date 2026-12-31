import { type WorkerFacts } from "./workers/list-facts.ts";
import { priceCoverage, type PriceCoverage } from "./coverage.ts";
import { project } from "./session-index.ts";
export { recordRevision } from "./session-index.ts";
import { join } from "node:path";
import { unknownCostText, unknownTurnsWords, withUnknown, type UnknownTurns } from "./cost-words.ts";
import { addCosts, formatCost, formatCostParts, respondedTo, type Cost, type SessionTotal, type Tokens, type TurnUsage } from "./cost.ts";
import { sessionsDir } from "./paths.ts";
import { readRecord, readRecordAsync } from "./record.ts";
import { findRecord } from "./reprint.ts";
import { runningIn } from "./running-mark.ts";
import { type SessionSummary, type WorkerLink, titleOf, summarise, summariseFile, withTitle, sessionSummaries, recordPaths, type ReadSession } from "./session-history.ts";
export * from "./session-history.ts";

// ---------------------------------------------------------------------------
// Data
// ---------------------------------------------------------------------------

/** One session as the list shows it. */
export type SessionListEntry = WorkerFacts & {
  endedAt?: string;
  id: string;
  /** ISO time the session started. */
  started?: string;
  provider?: string;
  model?: string;
  /** The project folder the session ran in. */
  cwd?: string;
  turns: number;
  /** "interrupted" when the record has no `session_end`: killed, or still running in another process. "running": a session `qm serve` is running now. */
  status: "ended" | "interrupted" | "running";
  /** An interrupted session no process holds (running-mark.ts): qm stopped without ending it, and Continue recovers it. */
  recoverable?: true;
  /** The status as `qm sessions` prints it, with "Handoff not started" when that is so. */
  statusText: string;
  endReason?: string;
  /** Null when there is no priced cost: unknown price, no turns or no usage, or costs that do not add into one. */
  cost: Cost | null;
  /** As in `SessionTotal`: the costs side by side, present only when they do not add into one. */
  costs?: Cost[];
  /** As in `SessionTotal`: providers whose price is unknown, present only with `costs`. */
  unpriced?: string[];
  /** As in `SessionTotal`: turns at unknown prices per provider, present when there are any. */
  unknownTurns?: UnknownTurns;
  /** The cost as `qm sessions` prints it, or why there is none. */
  costText: string;
  countedLocally: boolean;
  cacheUnreported: boolean;
  /** The session this one was started from by a Handoff. */
  autoFrom?: string;
  from?: string;
  /** How many times the session was continued after it ended (ticket 06); absent when never. */
  continued?: number;
  /** The first line of the developer's first message (`titleOf`); absent before one is sent. */
  title?: string;
  /** The developer's latest message, when it says something the title does not, and when it was sent. */
  latest?: string;
  askedAt?: string;
  workedAt?: string;
  brief?: WorkerLink;
  /**
   * True when the session drafted a Handoff that no session was started from.
   * Only in the session list, which scans every record; absent elsewhere.
   */
  handoffNotStarted?: boolean;
};

/** A total over sessions of one provider and unit, real or notional, never mixed. */
export type CostTotal = {
  provider: string;
  unit: string;
  notional: boolean;
  cost: Cost;
  sessions: number;
  countedLocally: boolean;
  cacheUnreported: boolean;
  /** As `qm sessions` prints it, e.g. `total: $0.016455 (anthropic, USD) over 2 sessions`. */
  text: string;
};

export type SessionList = {
  dir: string;
  /** Newest first. */
  sessions: SessionListEntry[];
  totals: CostTotal[];
  /** Sessions with usage but no price, per provider; in no total. */
  unpriced: { provider: string; sessions: number; turns: number; text: string }[];
};

export type CostRow = {
  turn: number;
  tokens: Tokens;
  /** Null when the turn got no response or its price is unknown. */
  cost: Cost | null;
  /** As `qm cost` prints it. */
  costText: string;
  countedLocally: boolean;
  cacheUnreported: boolean;
  /** Present when the turn got a response but its provider's price table has no price for its model. */
  priceUnknown?: { provider: string; model: string };
};

export type CostReport = {
  coverage: PriceCoverage;
  session: SessionListEntry;
  turns: CostRow[];
  total: { tokens: Tokens; cost: Cost | null; costs?: Cost[]; unpriced?: string[]; unknownTurns?: UnknownTurns; costText: string };
  /** Notes about the record's state, as `qm cost` prints them on stderr. */
  notes: string[];
};

/**
 * A cost cell: the labelled amount (and the same cost in any other unit the
 * provider's table gives, such as Copilot credits and dollars), or why there
 * is none. Counted-locally figures and unreported cache figures stay marked.
 */
function costCell(
  cost: Cost | null,
  countedLocally: boolean,
  provider: string | undefined,
  turns: number,
  responded: number,
  cacheUnreported = false,
  noResponse = "no usage",
): string {
  if (cost) return formatCost(cost, countedLocally, cacheUnreported);
  if (turns === 0) return "no turns";
  if (responded === 0) return noResponse;
  return unknownCostText(provider, undefined, countedLocally);
}

/** A session total's cost cell: one cost, or its costs side by side when they do not add into one (ADR-0018). */
function totalCell(s: SessionSummary): string {
  return formatCostParts(s.total) ?? (s.total.cost ? undefined : withUnknown(undefined, s.total.unknownTurns)) ?? costCell(s.total.cost, s.total.countedLocally, s.provider, s.total.turns, s.total.responded, s.total.cacheUnreported);
}

/** The total's `costs` and `unpriced`, when it has them, to spread into an entry. */
const costParts = (total: SessionTotal) => ({
  ...(total.costs ? { costs: total.costs } : {}),
  ...(total.unpriced ? { unpriced: total.unpriced } : {}),
  ...(total.unknownTurns ? { unknownTurns: total.unknownTurns } : {}),
});

export function listEntry(s: SessionSummary): SessionListEntry {
  const status = s.endReason ? "ended" : "interrupted";
  return {
    id: s.id,
    started: s.started,
    ...(s.endedAt && { endedAt: s.endedAt }),
    provider: s.provider,
    model: s.model,
    cwd: s.cwd,
    turns: s.total.turns,
    status,
    statusText: status,
    endReason: s.endReason,
    ...(status === "interrupted" && runningIn(s.id) === undefined ? { recoverable: true as const } : {}),
    cost: s.total.cost,
    ...costParts(s.total),
    costText: totalCell(s),
    countedLocally: s.total.countedLocally,
    cacheUnreported: s.total.cacheUnreported,
    ...(s.from ? { from: s.from } : {}),
    ...(s.autoFrom ? { autoFrom: s.autoFrom } : {}),
    ...(s.continued ? { continued: s.continued } : {}),
    ...withTitle(s.title),
    ...(s.latest ? { latest: s.latest } : {}),
    ...(s.askedAt ? { askedAt: s.askedAt } : {}),
    ...(s.workedAt ? { workedAt: s.workedAt } : {}),
    ...(s.brief ? { brief: s.brief } : {}),
    ...(s.route ? { route: s.route } : {}),
    ...(s.failed && { failed: s.failed }),
    ...(s.changedFiles !== undefined && { changedFiles: s.changedFiles }),
    ...(s.reviewedWorkers && { reviewedWorkers: s.reviewedWorkers }),
  };
}

/** An entry marked with whether its Handoff is still to be started, which only a scan of every record can tell. */
function withHandoffState(entry: SessionListEntry, notStarted: boolean): SessionListEntry {
  return { ...entry, handoffNotStarted: notStarted, statusText: notStarted ? `${entry.status}, Handoff not started` : entry.status };
}

/** "1 session", "2 sessions". */
export const plural = (n: number) => `${n} ${n === 1 ? "session" : "sessions"}`;

/**
 * A session's record, read strictly: an incomplete last line is left out
 * with a notice; any other unreadable line throws `DamagedRecordError`.
 */
export function readSession(path: string): ReadSession {
  let notice: string | undefined;
  const events = readRecord(path, (text) => {
    notice = text.replace(/^qm: /, "");
  });
  return { events, summary: summarise(path, events, notice ? 1 : 0), ...(notice ? { notice } : {}) };
}

/** The server's version: disk reads do not block other requests. */
export async function readSessionAsync(path: string): Promise<ReadSession> {
  let notice: string | undefined;
  const events = await readRecordAsync(path, (text) => {
    notice = text.replace(/^qm: /, "");
  });
  return { events, summary: summarise(path, events, notice ? 1 : 0), ...(notice ? { notice } : {}) };
}

function buildSessionList(sessions: readonly SessionSummary[], limit?: number): SessionList {
  // A Handoff is started when any record's `started_from` names its session, even outside the limit.
  const started = new Set(sessions.flatMap((s) => (s.from ? [s.from] : [])));
  const shown = limit === undefined ? sessions : sessions.slice(0, limit);
  return {
    dir: sessionsDir(),
    sessions: shown.map((s) => withHandoffState(listEntry(s), s.handoff && !started.has(s.id))),
    ...costTotals(shown),
  };
}

/** Every past session, newest first, with totals per provider and unit. */
export function sessionList(): SessionList {
  return buildSessionList(sessionSummaries());
}

/**
 * Totals over sessions, kept apart by provider and unit: Copilot's costs and
 * Anthropic's dollars are never added, even where both are in dollars.
 * Notional costs (Codex) are kept apart from real ones even within one
 * provider and unit. A session that switched provider (ADR-0018) adds each
 * of its parts to that part's own total and counts as a session in each.
 * Sessions with usage but no price are counted per provider, in no total;
 * so is a switched session's unpriced part.
 */
export function costTotals(sessions: readonly SessionSummary[]): Pick<SessionList, "totals" | "unpriced"> {
  const groups = new Map<string, Omit<CostTotal, "text" | "provider" | "unit" | "notional">>();
  const unpriced = new Map<string, { sessions: number; turns: number }>();
  const countUnpriced = (provider: string, turns: number) => {
    const known = unpriced.get(provider) ?? { sessions: 0, turns: 0 };
    unpriced.set(provider, { sessions: known.sessions + 1, turns: known.turns + turns });
  };
  for (const s of sessions) {
    const parts = s.total.cost ? [s.total.cost] : (s.total.costs ?? []);
    if (parts.length === 0) {
      if (s.total.responded > 0) {
        const unknown = s.total.unknownTurns ?? { [s.provider ?? "?"]: s.total.responded };
        for (const [provider, turns] of Object.entries(unknown)) countUnpriced(provider, turns);
      }
      continue;
    }
    for (const provider of s.total.unpriced ?? []) countUnpriced(provider, s.total.unknownTurns?.[provider] ?? 1);
    for (const cost of parts) {
      const key = `${cost.provider}\u0000${cost.unit}\u0000${cost.notional ? "notional" : "real"}`;
      const group = groups.get(key);
      if (!group) {
        groups.set(key, { cost, sessions: 1, countedLocally: s.total.countedLocally, cacheUnreported: s.total.cacheUnreported });
        continue;
      }
      // Same provider and unit, so this cannot be null.
      group.cost = addCosts(group.cost, cost)!;
      group.sessions += 1;
      group.countedLocally ||= s.total.countedLocally;
      group.cacheUnreported ||= s.total.cacheUnreported;
    }
  }
  return {
    totals: [...groups.values()].map((g) => ({
      provider: g.cost.provider,
      unit: g.cost.unit,
      notional: Boolean(g.cost.notional),
      ...g,
      text: `total: ${formatCost(g.cost, g.countedLocally, g.cacheUnreported)} over ${plural(g.sessions)}`,
    })),
    // Ticket 04: what the totals above leave out, said with them.
    unpriced: [...unpriced].map(([provider, n]) => ({
      provider,
      ...n,
      text: `+ ${unknownTurnsWords(n.turns)} (${provider}) over ${plural(n.sessions)}, in no total above`,
    })),
  };
}

/** One turn's row of the cost table, from its `turn_usage` event. */
export function costRow(turn: TurnUsage): CostRow {
  const cost = respondedTo(turn) ? turn.cost : null;
  const cacheUnreported = turn.cacheReported === false;
  return {
    turn: turn.turn,
    tokens: turn.tokens,
    cost,
    costText:
      respondedTo(turn) && !cost
        ? unknownCostText(turn.provider, turn.model, turn.countedLocally)
        : costCell(cost, turn.countedLocally, turn.provider, 1, respondedTo(turn) ? 1 : 0, cacheUnreported, "none (no response)"),
    countedLocally: turn.countedLocally,
    cacheUnreported,
    ...(respondedTo(turn) && !turn.cost ? { priceUnknown: { provider: turn.provider, model: turn.model } } : {}),
  };
}

/** One session's tokens and cost, turn by turn, with a total. */
export function costReport(s: SessionSummary): CostReport {
  const turns = s.turns.map(costRow);
  const notes: string[] = [];
  if (!s.endReason) notes.push(`the record has no session_end: the session was interrupted or is still running.`);
  if (s.unreadableLines > 0) {
    notes.push(`skipped ${s.unreadableLines} unreadable line${s.unreadableLines === 1 ? "" : "s"} (a torn write from a killed process).`);
  }
  return {
    session: listEntry(s),
    coverage: priceCoverage(s.turns),
    turns,
    total: {
      tokens: s.total.tokens,
      cost: s.total.cost,
      ...costParts(s.total),
      costText: totalCell(s),
    },
    notes,
  };
}

// ---------------------------------------------------------------------------
// Table layout
// ---------------------------------------------------------------------------

type Column = { title: string; align: "left" | "right" };

/** Columns padded to their widest cell, two spaces apart, trailing spaces trimmed. */
function table(columns: Column[], rows: string[][]): string {
  const widths = columns.map((column, i) => Math.max(column.title.length, ...rows.map((row) => row[i]!.length)));
  const line = (cells: string[]) =>
    cells
      .map((cell, i) => (columns[i]!.align === "right" ? cell.padStart(widths[i]!) : cell.padEnd(widths[i]!)))
      .join("  ")
      .trimEnd();
  return [line(columns.map((c) => c.title)), ...rows.map(line)].join("\n") + "\n";
}

const count = (n: number) => n.toLocaleString("en-US");

/** `2026-12-08T14:30:52.123Z` as `2026-12-08 14:30` (UTC). */
const startedCell = (iso: string | undefined) => (iso ? iso.replace("T", " ").slice(0, 16) : "?");

// ---------------------------------------------------------------------------
// qm sessions
// ---------------------------------------------------------------------------

/** `qm sessions`: past sessions, newest first, with per-provider-and-unit totals for the displayed rows. */
export function listSessions(limit?: number): string {
  const sessions = sessionSummaries();
  const list = buildSessionList(sessions, limit);
  if (list.sessions.length === 0) return `No sessions yet in ${list.dir}.\n`;

  const rows = list.sessions.map((s) => [
    startedCell(s.started),
    s.id,
    s.from ?? "-",
    s.provider ?? "?",
    s.model ?? "?",
    String(s.turns),
    s.costText,
    s.statusText,
    s.cwd ?? "?",
  ]);
  const columns: Column[] = [
    { title: "started (UTC)", align: "left" },
    { title: "session", align: "left" },
    { title: "from", align: "left" },
    { title: "provider", align: "left" },
    { title: "model", align: "left" },
    { title: "turns", align: "right" },
    { title: "cost", align: "left" },
    { title: "status", align: "left" },
    { title: "folder", align: "left" },
  ];
  const totals = [...list.totals.map((t) => t.text), ...list.unpriced.map((u) => u.text)];
  const showing = rows.length < sessions.length ? `showing ${rows.length} of ${sessions.length} sessions\n` : "";
  return table(columns, rows) + (totals.length > 0 ? "\n" + totals.join("\n") + "\n" : "") + showing;
}

// ---------------------------------------------------------------------------
// qm cost <session>
// ---------------------------------------------------------------------------

/** `qm cost <session>`: one row per turn and a total row. Notes about the record's state go to `notes`. */
export function costTable(session: string): { output: string; notes: string[] } {
  const report = costReport(summariseFile(findRecord(session)));
  return { output: sessionCostTable(report, "total"), notes: report.notes };
}

/** One session's heading and per-turn table, its last row labelled `totalLabel`. */
export function sessionCostTable(report: CostReport, totalLabel: "total" | "subtotal"): string {
  const s = report.session;
  const columns: Column[] = [
    { title: "turn", align: "right" },
    { title: "input", align: "right" },
    { title: "output", align: "right" },
    { title: "cached-read", align: "right" },
    { title: "cache-write", align: "right" },
    { title: "cost", align: "left" },
  ];
  const tokenCells = (t: Tokens) => [count(t.input), count(t.output), count(t.cacheRead), count(t.cacheWrite)];
  const rows = report.turns.map((turn) => [String(turn.turn), ...tokenCells(turn.tokens), turn.costText]);
  rows.push([totalLabel, ...tokenCells(report.total.tokens), report.total.costText]);

  const heading =
    `Session ${s.id} (${s.provider ?? "?"}, ${s.model ?? "?"}) started ${startedCell(s.started)} UTC in ${s.cwd ?? "?"}\n\n`;
  return heading + table(columns, rows);
}
