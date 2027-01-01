import { agentSizes } from "./agents/sizes.ts";
import { workerFact, workerFacts, workerRoute, type WorkerFacts } from "./workers/list-facts.ts";
import { existsSync, readdirSync } from "node:fs";
import { buildIndex, loadIndex, project, recordRevision, type SessionIndex } from "./session-index.ts";
import { basename, join } from "node:path";
import { textOf } from "./message-text.ts";
import { sessionTotal, type SessionTotal, type TurnUsage } from "./cost.ts";
import { sessionsDir } from "./paths.ts";
import { firstLines, lastEnd, timesContinued, type SessionEvent } from "./record.ts";
import { modelInEffect } from "./model-switch.ts";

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
export type SessionSummary = WorkerFacts & {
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
    case "session_start": {
      const agent = e.agent && typeof e.agent === "object" && "name" in e.agent ? e.agent.name : undefined;
      const valid = typeof agent === "string" && /^[a-z0-9][a-z0-9-]{0,39}$/.test(agent);
      const route = workerRoute(e.agent);
      const sizes = agentSizes(e.agentSizes);
      return { ...base, sessionId, provider, model, cwd: e.cwd, lead: e.bot === "quartermaster", ...(valid ? { agentName: agent } : {}), ...(route && { route }), ...(sizes && { agentSizes: sizes }) };
    }
    case "permission": return e.decision === "denied" ? base : undefined;
    case "model_changed": return { ...base, provider, model };
    case "started_from": return { ...base, sessionId, autoContinueCount: e.autoContinueCount, kind: e.kind,
      ...(e.kind === "brief" ? { access: e.access === "write" ? "write" : "read" } : {}),
      ...workerLink(e), text: e.kind === "brief" ? workerTitle(e) : undefined };
    case "user_message": {
      const typed = titleOf([e]);
      return typed ? { ...base, typed } : undefined;
    }
    case "turn_usage": return e;
    case "session_end": return { ...base, reason: e.reason };
    case "session_resumed":
    case "handoff": return base;
    default: return workerFact(e);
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
    ...withTitle((brief ? workerTitle(startedFrom) : undefined) ?? titleOf(events)),
    ...(!brief && latest && latest !== titleOf(events) ? { latest } : {}),
    ...(typeof asked?.time === "string" ? { askedAt: asked.time } : {}),
    ...withWorkedAt(text(events.findLast((e) => e.type === "turn_usage")?.time)),
    ...(brief ? { brief } : {}),
    ...workerFacts(events, !!brief),
  };
}

/**
 * A worker's title: the first line of its brief, the text under `WORKER.md`'s "## Brief" heading,
 * so workers are told apart by their jobs rather than by the framing every one of them starts with.
 * Undefined when the framing has no such heading (a project's own `WORKER.md`): `titleOf` then.
 */
function workerTitle(event?: SessionEvent) {
  return typeof event?.title === "string" && event.title.trim() ? event.title.trim().slice(0, 64) : briefTitle(event?.text);
}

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
export const withTitle = (title: string | undefined) => (title !== undefined ? { title } : {});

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

/** Keep compact facts across repeated library scans, including large libraries. */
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

export function sessionSummaries(): SessionSummary[] {
  const paths = recordPaths();
  const current = new Set(paths);
  for (const path of summaries.keys()) if (!current.has(path)) forgetHistory(path);
  return paths.map(summariseFile);
}
