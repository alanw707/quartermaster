import { flatten, sessionTree, type TreeSession } from "./tree.ts";

type Entry = TreeSession & { from?: string; autoFrom?: string; cwd?: string };

/** Count only links broken by this selection. Use the full list: automatic
 * predecessors can be hidden and workers can live in another worktree. */
export function splitLinks(entries: readonly Entry[], selection: readonly Entry[]) {
  const all = new Set(entries.map(e => e.id));
  const moving = new Set(selection.map(e => e.id));
  let handoffs = 0, workers = 0;
  for (const entry of entries) {
    const parent = entry.brief?.chief ?? entry.from ?? entry.autoFrom;
    if (!parent || !all.has(parent) || moving.has(parent) === moving.has(entry.id)) continue;
    if (entry.brief) workers++;
    else handoffs++;
  }
  return { handoffs, workers };
}
export type TrashTarget = { chief: string } | { folder: string };

/** The same visible roots and worker ownership in the sidebar and the delete preview. */
export function visibleSessions<T extends Entry>(entries: readonly T[]): T[] {
  const ids = new Set(entries.map(e => e.id));
  const replaced = new Map<string, string>();
  for (const e of entries) if (e.autoFrom && ids.has(e.autoFrom)) replaced.set(e.autoFrom, e.id);
  return entries.filter(e => !replaced.has(e.id)).map(e => {
    if (!e.brief) return e;
    let chief = e.brief.chief;
    for (let i = 0; i < replaced.size && replaced.has(chief); i++) chief = replaced.get(chief)!;
    return chief === e.brief.chief ? e : { ...e, brief: { ...e.brief, chief } };
  });
}

/** Select from the unfiltered sidebar, including workers in separate worktrees.
 * A folder also owns its hidden automatic predecessors. A single Chief does not. */
export function trashGroup<T extends Entry>(entries: readonly T[], target: TrashTarget): T[] {
  const roots = sessionTree(visibleSessions(entries));
  const all = new Map(entries.map(e => [e.id, e]));
  const selected = new Map<string, T>();
  const groups = "folder" in target
    ? roots.filter(r => r.session.cwd === target.folder)
    : roots.flatMap(root => flatten(root).filter(({ node }) => node.session.id === target.chief).map(({ node }) => node));
  for (const root of groups) {
    for (const { node } of flatten(root)) {
      let entry: T | undefined = node.session;
      while (entry && !selected.has(entry.id)) {
        selected.set(entry.id, entry);
        entry = "folder" in target && entry.autoFrom ? all.get(entry.autoFrom) : undefined;
      }
    }
  }
  return [...selected.values()].reverse();
}
