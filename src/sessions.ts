import { priceCoverage, type PriceCoverage } from "./coverage.ts";
import { existsSync, readdirSync } from "node:fs";
import { buildIndex, loadIndex, project, recordRevision, type SessionIndex } from "./session-index.ts";
export { recordRevision } from "./session-index.ts";
import { basename, join } from "node:path";
import { textOf } from "./message-text.ts";
import { unknownCostText, unknownTurnsWords, withUnknown, type UnknownTurns } from "./cost-words.ts";
import { addCosts, formatCost, formatCostParts, respondedTo, sessionTotal, type Cost, type SessionTotal, type Tokens, type TurnUsage } from "./cost.ts";
import { sessionsDir } from "./paths.ts";
import { firstLines, lastEnd, readRecord, readRecordAsync, timesContinued, type SessionEvent } from "./record.ts";
import { findRecord } from "./reprint.ts";
import { modelInEffect } from "./model-switch.ts";
import { runningIn } from "./running-mark.ts";

/**
 * Views over past session records: the session list (`qm sessions`) and the
 * per-turn cost table (`qm cost <session>`). Both read the JSONL files
 * through a rebuildable index. A record whose last line was
 * torn by a killed process, or which has no `session_end`, still reads.
 *
 * Each view is plain data first (`sessionList`, `costReport`), which
 * `qm serve` returns as JSON, and text second (`listSessions`, `costTable`),
 * laid out from the same data, so the app and the command line never
 * disagree on a figure.
 */

/** One session, summarised from its record. */
export type SessionSummary = {
  endedAt?: string;
  id: string;
  path: string;
  /** ISO time of the `session_start` event, if the record has one. */
  started?: string;
  cwd?: string;
  provider?: string;
  model?: string;
  turns: TurnUsage[];
  total: SessionTotal;
  /** The reason of the `session_end` the record ends on; absent when the session was interrupted or is still running, or running again after a continue. */
  endReason?: string;
  /** Lines that could not be parsed, normally one torn last line. */
  unreadableLines: number;
  /** The session this one was started from, by its `started_from` event (ADR-0002). */
  autoFrom?: string;
  from?: string;
  /** True when the record holds a Handoff (`handoff`), started or not. */
  handoff: boolean;
  /** How many times the session was continued after it ended (`session_resumed`, ticket 06); absent when never. */
  continued?: number;
  /** The session's title: the first line of the developer's first message (`titleOf`); absent before one is sent. */
  title?: string;
  /** The developer's latest message when it differs from the title, and when it was sent. */
  latest?: string;
  askedAt?: string;
  /** When the latest turn was recorded: a session is worked on long after its last message. */
  workedAt?: string;
  /** A Worker's link to its Chief, from its `started_from { kind: "brief" }` (ADR-0023): the Session Tree's edge. Absent for any other session. */
  brief?: WorkerLink;
};

/** Where a Worker came from: its chief's session, the `delegate` call and the job's place in it (1-based). */
export type WorkerLink = { chief: string; toolCallId: string; job: number };

/** The longest title kept; the app cuts it shorter to fit its row. */
const TITLE_LENGTH = 80;

/**
 * A session's title: the first non-blank line of the developer's first
 * message, as typed (before a skill expanded it), cut to `TITLE_LENGTH`.
 * Markdown headings are passed over for the first line of text (a Handoff
 * starts with "## Goal"), unless the message is nothing but headings.
 * Messages an extension, a recall note or Quartermaster put there are passed
 * over. Undefined when the developer has sent nothing yet.
 */
export function titleOf(events: readonly SessionEvent[]): string | undefined {
  for (const event of events) {
    if (event.type !== "user_message" || event.by !== undefined || event.writtenBy !== undefined) continue;
    const text = typeof event.typed === "string" ? event.typed : textOf((event.message as { content?: unknown } | undefined)?.content);
    const lines = text.split("\n").map((l) => l.trim()).filter((l) => l !== "");
    const heading = /^#{1,6}\s+/;
    const line = lines.find((l) => !heading.test(l)) ?? lines[0]?.replace(heading, "");
    if (line === undefined) continue;
    return line.length > TITLE_LENGTH ? `${line.slice(0, TITLE_LENGTH - 1).trimEnd()}…` : line;
  }
  return undefined;
}

// Only the fields needed for a session row. Keep the displayed title, never the rest of a prompt.
function summaryFact(e: SessionEvent): SessionEvent | undefined {
  const { type, seq, time, sessionId, provider, model } = e;
  const base = { type, seq, time };
  switch (type) {
    case "session_start": return { ...base, sessionId, provider, model, cwd: e.cwd };
    case "model_changed": return { ...base, provider, model };
    case "started_from": return { ...base, sessionId, autoContinueCount: e.autoContinueCount, kind: e.kind,
      ...workerLink(e), text: e.kind === "brief" ? briefTitle(e.text) : undefined };
    case "user_message": {
      const typed = titleOf([e]);
      return typed ? { ...base, typed } : undefined;
    }
    case "turn_usage": return e;
    case "session_end": return { ...base, reason: e.reason };
    case "session_resumed":
    case "handoff": return base;
  }
}

/** A session's summary from its events (however they were read). */
export function summarise(path: string, events: readonly SessionEvent[], unreadableLines: number): SessionSummary {
  const start = events.find((e) => e.type === "session_start");
  // A continued session is running again until its next session_end (ticket 06).
  const end = lastEnd(events);
  const continued = timesContinued(events);
  const turns = events.filter((e) => e.type === "turn_usage") as unknown as TurnUsage[];
  const text = (value: unknown) => (typeof value === "string" ? value : undefined);
  const startedFrom = events.find((e) => e.type === "started_from");
  const from = text(startedFrom?.sessionId);
  const brief = workerLink(startedFrom);
  // The model the session runs on now, or ended on: the last switch's (ADR-0018).
  const inEffect = modelInEffect(events);
  const asked = events.findLast((e) => e.type === "user_message" && titleOf([e]) !== undefined);
  const latest = asked && titleOf([asked]);
  return {
    id: text(start?.sessionId) ?? basename(path, ".jsonl"),
    path,
    started: text(start?.time),
    cwd: text(start?.cwd),
    provider: inEffect.provider ?? turns.at(-1)?.provider,
    model: inEffect.model ?? turns.at(-1)?.model,
    turns,
    total: sessionTotal(turns),
    endedAt: text(end?.time),
    endReason: end ? String(end.reason ?? "ended") : undefined,
    unreadableLines,
    ...(from ? { from } : {}),
    ...(from && typeof startedFrom?.autoContinueCount === "number" ? { autoFrom: from } : {}),
    handoff: events.some((e) => e.type === "handoff"),
    ...(continued > 0 ? { continued } : {}),
    ...withTitle((brief ? briefTitle(startedFrom?.text) : undefined) ?? titleOf(events)),
    ...(!brief && latest && latest !== titleOf(events) ? { latest } : {}),
    ...(typeof asked?.time === "string" ? { askedAt: asked.time } : {}),
    ...withWorkedAt(text(events.findLast((e) => e.type === "turn_usage")?.time)),
    ...(brief ? { brief } : {}),
  };
}

/**
 * A worker's title: the first line of its brief, the text under `WORKER.md`'s "## Brief" heading,
 * so workers are told apart by their jobs rather than by the framing every one of them starts with.
 * Undefined when the framing has no such heading (a project's own `WORKER.md`): `titleOf` then.
 */
export function briefTitle(framed: unknown): string | undefined {
  if (typeof framed !== "string") return undefined;
  const at = framed.search(/^## Brief[ \t]*$/m);
  if (at < 0) return undefined;
  const brief = framed.slice(at).replace(/^## Brief[ \t]*\r?\n/, "");
  return titleOf([{ type: "user_message", typed: brief } as unknown as SessionEvent]);
}

/** A worker's link to its chief, from a `started_from` that is a brief; undefined for a Handoff's or none. */
export function workerLink(startedFrom: SessionEvent | undefined): WorkerLink | undefined {
  if (startedFrom?.kind !== "brief" || typeof startedFrom.chief !== "string") return undefined;
  return {
    chief: startedFrom.chief,
    toolCallId: typeof startedFrom.toolCallId === "string" ? startedFrom.toolCallId : "",
    job: typeof startedFrom.job === "number" ? startedFrom.job : 0,
  };
}

const withWorkedAt = (workedAt: string | undefined) => (workedAt !== undefined ? { workedAt } : {});
const withTitle = (title: string | undefined) => (title !== undefined ? { title } : {});

// Summary and offset retention is independent of the transcript budget.
type Cached = { index: SessionIndex; summary: SessionSummary };
const summaries = new Map<string, Cached>();
const transcripts = new Map<string, { revision: string; events: SessionEvent[]; bytes: number }>();
const maxHistoryBytes = 24 * 1024 * 1024;
let historyBytes = 0;

function evictTranscript(path: string) {
  historyBytes -= transcripts.get(path)?.bytes ?? 0;
  transcripts.delete(path);
}

export function forgetHistory(path: string) {
  evictTranscript(path);
  summaries.delete(path);
}

function summaryFromIndex(path: string, index: SessionIndex) {
  const summary = summarise(path, index.facts, index.unreadableLines);
  // Titles in the index have already had Markdown and worker framing removed.
  const brief = summary.brief && index.facts.find(e => e.type === "started_from")?.text;
  const title = brief ?? index.facts.find(e => e.type === "user_message")?.typed;
  if (typeof title === "string") summary.title = title;
  return summary;
}

/** Every library pass (list, chain, tree, Handoff lookup) visits all records in
 * the same order, and a cyclic scan larger than the cache misses on every entry
 * under any eviction order. So the cap sits far above real libraries, and only
 * bounds memory for pathological ones. Entries hold summary facts, not events. */
export const SUMMARY_CACHE_LIMIT = 16_384;

/** Least recently used first: a hit moves the entry to the back. */
function recent(path: string): Cached | undefined {
  const saved = summaries.get(path);
  if (saved) {
    summaries.delete(path);
    summaries.set(path, saved);
  }
  return saved;
}

function remember(path: string, entry: Cached) {
  summaries.delete(path);
  while (summaries.size >= SUMMARY_CACHE_LIMIT) forgetHistory(summaries.keys().next().value!);
  summaries.set(path, entry);
  const { from, brief, id } = entry.summary;
  if (from && !brief) noteSuccessor(from, id, path);
  return entry;
}

// ---------------------------------------------------------------------------
// Handoff successors
// ---------------------------------------------------------------------------

/**
 * The library's Handoff edges as this process knows them: from a session to
 * the one started from its Handoff (a Handoff starts at most one, ADR-0002),
 * with that session's record. The old record never names its successor, so
 * the edge is learned from the successor's `started_from`: from summaries as
 * they are made, from a start in this process (`noteSuccessor`), and for a
 * record not seen before, from its first two lines.
 */
const successors = new Map<string, { id: string; path: string }>();
/** Records whose first two lines have been read: a record's start never changes once written. */
const startsRead = new Set<string>();

/** Learn that `id`, whose record is `path`, was started from the Handoff of `from`. */
export function noteSuccessor(from: string, id: string, path: string): void {
  if (!successors.has(from)) successors.set(from, { id, path });
  startsRead.add(path);
}

/**
 * The session started from this session's Handoff, from what this process
 * knows, reading only the starts of records it has not seen. A start in
 * another process since is found by its new record; a successor whose record
 * has gone (to the trash) is forgotten. For display and early refusals: a
 * start itself checks again by reading every record under its claim
 * (`startedFromHandoffOf` in handoff.ts).
 */
export function handoffSuccessor(sessionId: string, readStart: (path: string) => { from?: string; id?: string; whole: boolean }): string | undefined {
  const known = successors.get(sessionId);
  if (known) {
    if (existsSync(known.path)) return known.id;
    successors.delete(sessionId);
    startsRead.delete(known.path);
  }
  for (const path of recordPaths()) {
    if (startsRead.has(path)) continue;
    let start;
    try {
      start = readStart(path);
    } catch {
      continue;
    }
    if (start.from && start.id) noteSuccessor(start.from, start.id, path);
    // A record caught between its first two appends is read again next time.
    else if (start.whole) startsRead.add(path);
  }
  return successors.get(sessionId)?.id;
}

export function indexedSession(path: string, revision = recordRevision(path)): Cached {
  const saved = recent(path);
  if (saved?.index.revision === revision) return saved;
  const old = loadIndex(path) ?? saved?.index;
  const index = old?.revision === revision ? old : buildIndex(path, revision, summaryFact, old).index;
  const summary = summaryFromIndex(path, index);
  forgetHistory(path);
  return remember(path, { index, summary });
}

export function hasIndex(path: string, revision: string) {
  if (recent(path)?.index.revision === revision) return true;
  const index = loadIndex(path);
  if (index?.revision !== revision) return false;
  remember(path, { index, summary: summaryFromIndex(path, index) });
  return true;
}

/**
 * A record's summary from its index, in memory or saved, when the index is of
 * this revision and the record read strictly: no event is read. Undefined
 * otherwise, for the caller to read the record.
 */
export function indexedSummary(path: string, revision: string): SessionSummary | undefined {
  if (!hasIndex(path, revision)) return undefined;
  const saved = summaries.get(path);
  return saved?.index.strict ? saved.summary : undefined;
}

export function cachedHistory(path: string, revision: string, mode: "history" | "request-list" = "history"): ReadSession | undefined {
  const saved = summaries.get(path);
  if (saved?.index.revision !== revision || !saved.index.strict) return;
  const cached = transcripts.get(path);
  if (mode === "history" && cached?.revision === revision) return { events: cached.events, summary: saved.summary };
  return project(path, saved.index, mode, (events, bytes) => {
    if (mode === "history" && bytes <= maxHistoryBytes) {
      while (transcripts.size && historyBytes + bytes > maxHistoryBytes) evictTranscript(transcripts.keys().next().value!);
      transcripts.set(path, { revision, events, bytes });
      historyBytes += bytes;
    }
    return { events, summary: saved.summary };
  });
}

export function summariseFile(path: string): SessionSummary {
  return indexedSession(path).summary;
}

// ---------------------------------------------------------------------------
// Data
// ---------------------------------------------------------------------------

/** One session as the list shows it. */
export type SessionListEntry = {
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
  /** A Worker's chief, `delegate` call and job (`SessionSummary.brief`); absent for any other session. */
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
  };
}

/** An entry marked with whether its Handoff is still to be started, which only a scan of every record can tell. */
function withHandoffState(entry: SessionListEntry, notStarted: boolean): SessionListEntry {
  return { ...entry, handoffNotStarted: notStarted, statusText: notStarted ? `${entry.status}, Handoff not started` : entry.status };
}

/** "1 session", "2 sessions". */
export const plural = (n: number) => `${n} ${n === 1 ? "session" : "sessions"}`;

/** The path of every session record, newest first. */
export function recordPaths(): string[] {
  const dir = sessionsDir();
  const files = existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith(".jsonl")) : [];
  // Session ids start with the UTC start second, so names sort by start time. Sessions started in
  // the same second (their ids differ only in the random suffix) are put in the order their
  // `session_start` says, to the millisecond; only those records' first lines are read.
  const second = (name: string) => name.slice(0, 15);
  const starts = new Map<string, string>();
  const startOf = (name: string) => {
    let start = starts.get(name);
    if (start === undefined) {
      start = startTime(join(dir, name));
      starts.set(name, start);
    }
    return start;
  };
  return files
    .sort((a, b) => {
      if (second(a) !== second(b)) return second(a) < second(b) ? 1 : -1;
      const [x, y] = [startOf(a), startOf(b)];
      if (x !== y) return x < y ? 1 : -1;
      return a < b ? 1 : a > b ? -1 : 0;
    })
    .map((name) => join(dir, name));
}

/** The ISO time a record's first event (its `session_start`) was written; empty when it cannot be read. */
function startTime(path: string): string {
  try {
    const time = JSON.parse(firstLines(path, 1, 1024 * 1024)[0] ?? "").time;
    return typeof time === "string" ? time : "";
  } catch {
    return "";
  }
}

/** A session record read strictly, with its summary. */
export type ReadSession = { events: SessionEvent[]; summary: SessionSummary; notice?: string };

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

function sessionSummaries(): SessionSummary[] {
  const paths = recordPaths();
  const current = new Set(paths);
  for (const path of summaries.keys()) if (!current.has(path)) forgetHistory(path);
  return paths.map(summariseFile);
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
