import { priceCoverage, type PriceCoverage } from "./coverage.ts";
import { findRecord } from "./reprint.ts";
import {
  costReport,
  costTotals,
  plural,
  recordPaths,
  sessionCostTable,
  summariseFile,
  type CostReport,
  type SessionList,
  type SessionSummary,
} from "./sessions.ts";

/**
 * Session Chains (GLOSSARY): sessions linked by Handoffs, each started from
 * the one before. The link is only in the newer record's `started_from`
 * (ADR-0002), so a chain is followed backwards through `started_from` and
 * forwards by scanning every record for a `started_from` naming the session.
 *
 * `chainOf` is the pure walk; `chainReport` reads the records and costs the
 * chain, which `qm serve` returns as JSON and `chainCostTable` lays out for
 * `qm cost <session> --chain`, so the two never disagree on a figure.
 */

/** A session's chain, oldest first. */
export type SessionChain = {
  sessions: SessionSummary[];
  /** What cut the chain short or made it ambiguous: a missing record, a loop, a fork. */
  notices: string[];
};

/**
 * The chain of the session `id`, oldest first, from the summaries of every
 * session record (`summarise`, a pure read of a record's events). A
 * `started_from` naming a session with no record ends the chain there, with
 * a notice. A loop or a fork, which only a damaged or hand-edited record can
 * make (one start per Handoff, ADR-0002), is cut with a notice too. Throws
 * when `id` names none of the sessions.
 */
export function chainOf(summaries: readonly SessionSummary[], id: string): SessionChain {
  const byId = new Map(summaries.map((s) => [s.id, s]));
  const start = byId.get(id);
  if (!start) throw new Error(`no session "${id}" among the records`);

  // Every session's successors, oldest first.
  const successors = new Map<string, SessionSummary[]>();
  for (const s of summaries) {
    if (!s.from) continue;
    successors.set(s.from, [...(successors.get(s.from) ?? []), s]);
  }
  for (const list of successors.values()) list.sort((a, b) => (a.started ?? a.id).localeCompare(b.started ?? b.id));

  const notices: string[] = [];
  const seen = new Set([start.id]);
  const chain = [start];

  for (let first = start; first.from; ) {
    const before = byId.get(first.from);
    if (!before) {
      notices.push(`session ${first.id} was started from session ${first.from}, whose record is missing; the chain starts here.`);
      break;
    }
    if (seen.has(before.id)) {
      notices.push(`session ${first.id} was started from session ${before.id}, which is later in the chain; the chain starts here.`);
      break;
    }
    seen.add(before.id);
    chain.unshift(before);
    first = before;
  }

  for (let last = start; ; ) {
    const after = successors.get(last.id);
    if (!after) break;
    if (after.length > 1) {
      notices.push(
        `${after.length} sessions were started from session ${last.id} (${after.map((s) => s.id).join(", ")}); the chain follows the first.`,
      );
    }
    const next = after[0]!;
    if (seen.has(next.id)) {
      notices.push(`session ${next.id} was started from session ${last.id}, which is later in the chain; the chain ends here.`);
      break;
    }
    seen.add(next.id);
    chain.push(next);
    last = next;
  }

  return { sessions: chain, notices };
}

/** A session's chain, costed: every session's turns, and totals per provider and unit. */
export type ChainReport = {
  coverage: PriceCoverage;
  /** The session asked about. */
  id: string;
  /** Where it stands in the chain, from 1. */
  position: number;
  /** The session before it in the chain, or null at the start. */
  previous: string | null;
  /** The session after it, or null at the end. */
  next: string | null;
  /** Every session of the chain, oldest first, each with its turns and subtotal. */
  sessions: CostReport[];
  /** One per provider, unit and real or notional cost; never added across them. */
  totals: SessionList["totals"];
  /** Sessions with usage but no price, per provider; in no total. */
  unpriced: SessionList["unpriced"];
  /** From `chainOf`: what cut the chain short, such as a missing record. */
  notices: string[];
};

/** The chain of a session given by id or prefix. Throws `ReprintError` for no such session. */
export function chainReport(session: string): ChainReport {
  const id = summariseFile(findRecord(session)).id;
  const chain = chainOf(recordPaths().map(summariseFile), id);
  const at = chain.sessions.findIndex((s) => s.id === id);
  return {
    id,
    position: at + 1,
    previous: chain.sessions[at - 1]?.id ?? null,
    next: chain.sessions[at + 1]?.id ?? null,
    sessions: chain.sessions.map(costReport),
    coverage: priceCoverage(chain.sessions.flatMap((session) => session.turns)),
    ...costTotals(chain.sessions),
    notices: chain.notices,
  };
}

/** `qm cost <session> --chain`: each session's table with a subtotal, then the chain's totals. Notes go to `notes`. */
export function chainCostTable(session: string): { output: string; notes: string[] } {
  const report = chainReport(session);
  const ids = report.sessions.map((s) => s.session.id);
  const chain = `Chain of ${plural(ids.length)}`;
  const tables = report.sessions.map((s) => sessionCostTable(s, "subtotal")).join("\n");
  const totals = [...report.totals, ...report.unpriced].map((t) => t.text);
  const output =
    `${chain}, from ${ids[0]} to ${ids.at(-1)}\n\n` +
    tables +
    `\n${chain}, by provider and unit:\n` +
    (totals.length > 0 ? totals.join("\n") : "no usage") +
    "\n";
  const notes = [...report.notices, ...report.sessions.flatMap((s) => s.notes.map((note) => `session ${s.session.id}: ${note}`))];
  return { output, notes };
}
