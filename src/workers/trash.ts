import { flatten, sessionTree, type TreeSession } from "./tree.ts";

type Entry = TreeSession & { autoFrom?: string; cwd?: string };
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
    ? roots.filter(r => r.session.cwd?.toLowerCase() === target.folder.toLowerCase())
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
