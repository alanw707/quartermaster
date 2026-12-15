import type { CostReport } from "../sessions.ts";

/**
 * The Session Tree (GLOSSARY; milestone ten, ticket 07; ADR-0023): a chief together with every
 * worker it started, directly or indirectly. The link is only in the worker's record, its
 * `started_from { kind: "brief", chief }` (`SessionSummary.brief`), so a tree is built from the
 * summaries of every session, as a chain is (`chainOf`). Handoff chains are not trees and stay as
 * they are: a session started from a Handoff is a root of its own, never a chief's worker.
 *
 * Pure, and over anything with an `id` and a `brief`, so the app builds the same tree from the
 * session list's entries as the core builds from its summaries.
 */

/** What the tree reads of a session: its id, its link to its chief when it is a worker, and when it started. */
export type TreeSession = { id: string; started?: string; brief?: { chief: string; job?: number } };

/** A session in its tree: the session and the workers it started, in the order they were started. */
export type TreeNode<T extends TreeSession> = { session: T; workers: TreeNode<T>[] };

/** Workers in the order their chief started them: by start time, then by job within one call. */
function byStart(a: TreeSession, b: TreeSession): number {
  const time = (a.started ?? a.id).localeCompare(b.started ?? b.id);
  return time !== 0 ? time : (a.brief?.job ?? 0) - (b.brief?.job ?? 0);
}

/**
 * Every session as a forest: each root (a session that is no worker, or a worker whose chief's
 * record is missing) with its workers nested under it, workers of workers nested again. Roots
 * keep the order they are given in. A loop of chiefs, which only a hand-edited record can make,
 * is cut where it closes: its first session given becomes a root.
 */
export function sessionTree<T extends TreeSession>(sessions: readonly T[]): TreeNode<T>[] {
  const ids = new Set(sessions.map((s) => s.id));
  const isRoot = (s: T) => s.brief === undefined || s.brief.chief === s.id || !ids.has(s.brief.chief);
  const workersOf = new Map<string, T[]>();
  for (const s of sessions) {
    if (isRoot(s)) continue;
    const chief = s.brief!.chief;
    workersOf.set(chief, [...(workersOf.get(chief) ?? []), s]);
  }
  for (const list of workersOf.values()) list.sort(byStart);

  const placed = new Set<string>();
  const node = (session: T): TreeNode<T> => {
    placed.add(session.id);
    const workers = (workersOf.get(session.id) ?? []).filter((w) => !placed.has(w.id));
    // Marked before descending, so a loop below cannot come back up to them.
    for (const w of workers) placed.add(w.id);
    return { session, workers: workers.map(node) };
  };
  const roots = sessions.filter(isRoot).map(node);
  // Whatever no root reached is in a loop of chiefs: each such loop starts at its first session given.
  for (const s of sessions) if (!placed.has(s.id)) roots.push(node(s));
  // Back in the given order: a loop's root goes where its session was.
  const order = new Map(sessions.map((s, i) => [s.id, i]));
  return roots.sort((a, b) => order.get(a.session.id)! - order.get(b.session.id)!);
}

/** The tree session `id` is in, from its outermost chief down. Undefined when `id` names none of the sessions. */
export function treeOf<T extends TreeSession>(sessions: readonly T[], id: string): TreeNode<T> | undefined {
  return sessionTree(sessions).find((root) => flatten(root).some((entry) => entry.node.session.id === id));
}

/** A tree's sessions depth first, each chief before its workers, with its depth (the root's is 0). */
export function flatten<T extends TreeSession>(root: TreeNode<T>, depth = 0): { node: TreeNode<T>; depth: number }[] {
  return [{ node: root, depth }, ...root.workers.flatMap((w) => flatten(w, depth + 1))];
}

/** How many workers a chief started, directly or indirectly. */
export function workerCount(node: TreeNode<TreeSession>): number {
  return node.workers.reduce((n, w) => n + 1 + workerCount(w), 0);
}

/** A tree response always starts at the root, even when opened from a worker. */
export function treeOutput(sessions: readonly (Pick<CostReport, "turns"> & { depth: number })[]) {
  let chief = 0, workers = 0, localTurns = 0;
  for (const session of sessions) {
    for (const turn of session.turns) {
      if (session.depth === 0) chief += turn.tokens.output;
      else workers += turn.tokens.output;
      if (turn.countedLocally) localTurns++;
    }
  }
  return { chief, workers, total: chief + workers, localTurns };
}
