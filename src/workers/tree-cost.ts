import { priceCoverage, type PriceCoverage } from "../coverage.ts";
import { findRecord } from "../reprint.ts";
import { costReport, costTotals, plural, recordPaths, summariseFile, type CostReport, type SessionList, type SessionSummary } from "../sessions.ts";
import { flatten, treeOf } from "./tree.ts";

/**
 * A Session Tree costed (milestone ten, ticket 07): the chief's and each worker's cost, and the
 * tree's totals per provider and unit, notional apart from billed (`costTotals`): a worker on
 * another provider, or under a subscription, is never added into the chief's figure. `qm serve`
 * returns `treeReport` as JSON and `treeCostTable` lays it out for `qm cost <session> --tree`, so
 * the two never disagree on a figure.
 */

/** One session of a tree, costed, with its place in the tree. */
export type TreeSessionReport = CostReport & {
  /** 0 for the chief at the root, 1 for its workers, 2 for theirs. */
  depth: number;
  /** A worker's chief, `delegate` call and job; absent for the root. */
  brief?: SessionSummary["brief"];
};

export type TreeReport = {
  coverage: PriceCoverage;
  /** The session asked about. */
  id: string;
  /** The tree's outermost chief. */
  root: string;
  /** Every session of the tree, depth first, each chief before its workers. */
  sessions: TreeSessionReport[];
  /** One per provider, unit and real or notional cost; never added across them. */
  totals: SessionList["totals"];
  /** Sessions with usage but no price, per provider; in no total. */
  unpriced: SessionList["unpriced"];
};

/** The tree of a session given by id or prefix, from its outermost chief. Throws `ReprintError` for no such session. */
export function treeReport(session: string): TreeReport {
  const id = summariseFile(findRecord(session)).id;
  return treeReportOf(recordPaths().map(summariseFile), id);
}

/** The tree of session `id` among `summaries`, costed. Pure. */
export function treeReportOf(summaries: readonly SessionSummary[], id: string): TreeReport {
  const tree = treeOf(summaries, id);
  if (!tree) throw new Error(`no session "${id}" among the records`);
  const entries = flatten(tree);
  return {
    id,
    root: tree.session.id,
    coverage: priceCoverage(entries.flatMap(({ node }) => node.session.turns)),
    sessions: entries.map(({ node, depth }) => ({ ...costReport(node.session), depth, ...(node.session.brief ? { brief: node.session.brief } : {}) })),
    ...costTotals(entries.map(({ node }) => node.session)),
  };
}

/** Columns padded to their widest cell, two spaces apart, trailing spaces trimmed. */
function table(titles: string[], right: boolean[], rows: string[][]): string {
  const widths = titles.map((title, i) => Math.max(title.length, ...rows.map((row) => row[i]!.length)));
  const line = (cells: string[]) =>
    cells
      .map((cell, i) => (right[i] ? cell.padStart(widths[i]!) : cell.padEnd(widths[i]!)))
      .join("  ")
      .trimEnd();
  return [line(titles), ...rows.map(line)].join("\n") + "\n";
}

/** `qm cost <session> --tree`: one row per session of the tree, the chief first, workers indented under it; then the tree's totals. */
export function treeCostTable(session: string): { output: string; notes: string[] } {
  const report = treeReport(session);
  return { output: treeCostText(report), notes: treeNotes(report) };
}

export function treeCostText(report: TreeReport): string {
  const workers = report.sessions.length - 1;
  const rows = report.sessions.map((s) => [
    `${"  ".repeat(s.depth)}${s.depth === 0 ? "chief" : "worker"}`,
    s.session.id,
    s.brief ? String(s.brief.job) : "-",
    s.session.provider ?? "?",
    s.session.model ?? "?",
    String(s.session.turns),
    s.total.costText,
    s.session.statusText,
  ]);
  const titles = ["role", "session", "job", "provider", "model", "turns", "cost", "status"];
  const right = [false, false, true, false, false, true, false, false];
  const totals = [...report.totals, ...report.unpriced].map((t) => t.text);
  return (
    `Session Tree of ${report.root}: the chief and ${workers} worker${workers === 1 ? "" : "s"}\n\n` +
    table(titles, right, rows) +
    `\nSession Tree of ${plural(report.sessions.length)}, by provider and unit:\n` +
    (totals.length > 0 ? totals.join("\n") : "no usage") +
    "\n"
  );
}

/** Notes about the tree's records, as `qm cost` prints them on stderr. */
export function treeNotes(report: TreeReport): string[] {
  return report.sessions.flatMap((s) => s.notes.map((note) => `session ${s.session.id}: ${note}`));
}
