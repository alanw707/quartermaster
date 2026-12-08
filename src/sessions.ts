import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { addCosts, formatCost, respondedTo, sessionTotal, type Cost, type SessionTotal, type TurnUsage } from "./cost.ts";
import { sessionsDir } from "./paths.ts";
import type { SessionEvent } from "./record.ts";
import { findRecord } from "./reprint.ts";

/**
 * Views over past session records: the session list (`qm sessions`) and the
 * per-turn cost table (`qm cost <session>`). Both read the JSONL files
 * directly; there is no index in this milestone. A record whose last line was
 * torn by a killed process, or which has no `session_end`, still reads.
 */

/** One session, summarised from its record. */
type SessionSummary = {
  id: string;
  path: string;
  /** ISO time of the `session_start` event, if the record has one. */
  started?: string;
  cwd?: string;
  provider?: string;
  model?: string;
  turns: TurnUsage[];
  total: SessionTotal;
  /** The `session_end` reason; absent when the session was interrupted or is still running. */
  endReason?: string;
  /** Lines that could not be parsed, normally one torn last line. */
  unreadableLines: number;
};

/** Read a record, skipping lines that are not valid JSON instead of failing on them. */
function readRecordTolerant(path: string): { events: SessionEvent[]; unreadableLines: number } {
  const events: SessionEvent[] = [];
  let unreadableLines = 0;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (line.trim().length === 0) continue;
    try {
      events.push(JSON.parse(line) as SessionEvent);
    } catch {
      unreadableLines += 1;
    }
  }
  return { events, unreadableLines };
}

function summarise(path: string): SessionSummary {
  const { events, unreadableLines } = readRecordTolerant(path);
  const start = events.find((e) => e.type === "session_start");
  const end = events.find((e) => e.type === "session_end");
  const turns = events.filter((e) => e.type === "turn_usage") as unknown as TurnUsage[];
  const text = (value: unknown) => (typeof value === "string" ? value : undefined);
  return {
    id: text(start?.sessionId) ?? basename(path, ".jsonl"),
    path,
    started: text(start?.time),
    cwd: text(start?.cwd),
    provider: text(start?.provider) ?? turns[0]?.provider,
    model: text(start?.model) ?? turns[0]?.model,
    turns,
    total: sessionTotal(turns),
    endReason: end ? String(end.reason ?? "ended") : undefined,
    unreadableLines,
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
  return `price unknown (${provider ?? "unknown provider"}${countedLocally ? ", counted locally" : ""})`;
}

/** `2026-12-08T14:30:52.123Z` as `2026-12-08 14:30` (UTC). */
const startedCell = (iso: string | undefined) => (iso ? iso.replace("T", " ").slice(0, 16) : "?");

// ---------------------------------------------------------------------------
// qm sessions
// ---------------------------------------------------------------------------

/** `qm sessions`: every past session, newest first, with per-provider-and-unit totals. */
export function listSessions(): string {
  const dir = sessionsDir();
  const files = existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith(".jsonl")) : [];
  if (files.length === 0) return `No sessions yet in ${dir}.\n`;

  // Session ids start with the UTC start time, so names sort by start time.
  const sessions = files
    .sort()
    .reverse()
    .map((name) => summarise(join(dir, name)));

  const rows = sessions.map((s) => [
    startedCell(s.started),
    s.id,
    s.provider ?? "?",
    s.model ?? "?",
    String(s.total.turns),
    costCell(s.total.cost, s.total.countedLocally, s.provider, s.total.turns, s.total.responded, s.total.cacheUnreported),
    s.endReason ? "ended" : "interrupted",
    s.cwd ?? "?",
  ]);
  const columns: Column[] = [
    { title: "started (UTC)", align: "left" },
    { title: "session", align: "left" },
    { title: "provider", align: "left" },
    { title: "model", align: "left" },
    { title: "turns", align: "right" },
    { title: "cost", align: "left" },
    { title: "status", align: "left" },
    { title: "folder", align: "left" },
  ];

  // Totals are kept apart by provider and unit: Copilot's costs and Anthropic's
  // dollars are never added, even where both are in dollars. Notional costs
  // (Codex) are kept apart from real ones even within one provider and unit.
  const groups = new Map<string, { cost: Cost; sessions: number; countedLocally: boolean; cacheUnreported: boolean }>();
  const unpriced = new Map<string, number>();
  for (const s of sessions) {
    const cost = s.total.cost;
    if (!cost) {
      if (s.total.responded > 0) unpriced.set(s.provider ?? "?", (unpriced.get(s.provider ?? "?") ?? 0) + 1);
      continue;
    }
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
  const plural = (n: number) => `${n} ${n === 1 ? "session" : "sessions"}`;
  const totals = [...groups.values()].map(
    (g) => `total: ${formatCost(g.cost, g.countedLocally, g.cacheUnreported)} over ${plural(g.sessions)}`,
  );
  for (const [provider, n] of unpriced) totals.push(`price unknown (${provider}) for ${plural(n)}, not in any total`);

  return table(columns, rows) + (totals.length > 0 ? "\n" + totals.join("\n") + "\n" : "");
}

// ---------------------------------------------------------------------------
// qm cost <session>
// ---------------------------------------------------------------------------

/** `qm cost <session>`: one row per turn and a total row. Notes about the record's state go to `notes`. */
export function costTable(session: string): { output: string; notes: string[] } {
  const s = summarise(findRecord(session));
  const columns: Column[] = [
    { title: "turn", align: "right" },
    { title: "input", align: "right" },
    { title: "output", align: "right" },
    { title: "cached-read", align: "right" },
    { title: "cache-write", align: "right" },
    { title: "cost", align: "left" },
  ];
  const tokenCells = (t: TurnUsage["tokens"]) => [count(t.input), count(t.output), count(t.cacheRead), count(t.cacheWrite)];
  const rows = s.turns.map((turn) => [
    String(turn.turn),
    ...tokenCells(turn.tokens),
    costCell(respondedTo(turn) ? turn.cost : null, turn.countedLocally, turn.provider, 1, respondedTo(turn) ? 1 : 0, turn.cacheReported === false, "none (no response)"),
  ]);
  rows.push(["total", ...tokenCells(s.total.tokens), costCell(s.total.cost, s.total.countedLocally, s.provider, s.total.turns, s.total.responded, s.total.cacheUnreported)]);

  const heading =
    `Session ${s.id} (${s.provider ?? "?"}, ${s.model ?? "?"}) started ${startedCell(s.started)} UTC in ${s.cwd ?? "?"}\n\n`;
  const notes: string[] = [];
  if (!s.endReason) notes.push(`the record has no session_end: the session was interrupted or is still running.`);
  if (s.unreadableLines > 0) {
    notes.push(`skipped ${s.unreadableLines} unreadable line${s.unreadableLines === 1 ? "" : "s"} (a torn write from a killed process).`);
  }
  return { output: heading + table(columns, rows), notes };
}
