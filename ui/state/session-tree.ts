/**
 * The session list as the sidebar lays it out (milestone ten, ticket 07): grouped by folder, with
 * each chief's workers nested under it (`sessionTree`). Pure, over what it reads of a list entry
 * (`ListEntry` in session-list.ts), so a test reads it without a page.
 */
import { sessionTree, type TreeNode } from "../../src/workers/tree.ts";

/** What these read of a list entry. */
export type TreeEntry = {
  id: string;
  started?: string;
  cwd?: string;
  brief?: { chief: string; toolCallId: string; job: number };
  live?: { status: string; busy: boolean };
};

/** The sessions grouped by folder: groups ordered by their newest session, sessions newest first. */
export function byFolder<T extends { cwd?: string }>(entries: readonly T[]): { folder: string; sessions: T[] }[] {
  const groups = new Map<string, T[]>();
  for (const entry of entries) {
    const folder = entry.cwd ?? "(unknown folder)";
    // Match the exact path used by trashGroup, including on case-sensitive shares.
    const key = folder;
    const group = groups.get(key);
    if (group) group.push(entry);
    else groups.set(key, [entry]);
  }
  return [...groups.values()].map((sessions) => ({ folder: sessions[0]!.cwd ?? "(unknown folder)", sessions }));
}

/**
 * The sessions as the sidebar shows them: workers nested under their chief (`sessionTree`), and
 * the chiefs and other sessions grouped by folder as `byFolder` groups them. A worker stays under
 * its chief whatever folder it works in (a writing worker's worktree), so a tree is never split
 * across groups.
 */
export function treeByFolder<T extends TreeEntry>(entries: readonly T[]): { folder: string; nodes: TreeNode<T>[] }[] {
  const roots = sessionTree(entries);
  const byId = new Map(roots.map((node) => [node.session.id, node]));
  return byFolder(roots.map((node) => node.session)).map(({ folder, sessions }) => ({ folder, nodes: sessions.map((s) => byId.get(s.id)!) }));
}

/** Whether a session is running a turn now, or waiting for an answer: a running worker shows running under its chief. */
export const isRunning = (entry: TreeEntry): boolean => entry.live !== undefined && (entry.live.busy || entry.live.status === "waiting");

/** What a chief's collapsed workers say: how many, and how many of them are running ("2 workers, 1 running"). */
export function workersWords(node: TreeNode<TreeEntry>): string {
  const all: TreeEntry[] = [];
  const walk = (n: TreeNode<TreeEntry>): void => {
    for (const w of n.workers) {
      all.push(w.session);
      walk(w);
    }
  };
  walk(node);
  const running = all.filter(isRunning).length;
  return `${all.length} worker${all.length === 1 ? "" : "s"}${running > 0 ? `, ${running} running` : ""}`;
}

/** The workers a `delegate` call of session `chief` started, in the order of their jobs: what its card links to. */
export function workersOfCall<T extends TreeEntry>(entries: readonly T[], chief: string, toolCallId: string): T[] {
  return entries.filter((e) => e.brief?.chief === chief && e.brief.toolCallId === toolCallId).sort((a, b) => a.brief!.job - b.brief!.job);
}
