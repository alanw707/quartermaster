import { existsSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { sessionsDir } from "./paths.ts";
import { lastEnd, readRecord } from "./record.ts";
import { gitInfo, type Leftovers, leftoversText, samePath, recordedWorktree, worktreeFolders, worktreeLeftovers, worktreesDir } from "./workspace.ts";

/** One folder of `qm worktrees --json`. `session`, `ended` and `leftovers` are null when no session's record claims it. */
export type WorktreeListingItem = {
  path: string;
  gitWorktree: boolean;
  branch: string | null;
  worktreeOf: string | null;
  session: string | null;
  ended: boolean | null;
  changed: boolean;
  leftovers: Leftovers | null;
};

/** What one folder holds, read once for either rendering; `recordedBranch` is the session's branch for the text. */
type Entry = WorktreeListingItem & { recordedBranch: string | null };

async function entries(): Promise<Entry[]> {
  const records = existsSync(sessionsDir()) ? readdirSync(sessionsDir()).filter((name) => name.endsWith(".jsonl")) : [];
  const result: Entry[] = [];
  for (const path of worktreeFolders()) {
    const git = await gitInfo(path);
    const entry: Entry = {
      path, gitWorktree: Boolean(git?.worktreeOf), branch: git?.branch ?? null, worktreeOf: git?.worktreeOf ?? null,
      session: null, ended: null, changed: false, leftovers: null, recordedBranch: null,
    };
    result.push(entry);
    if (!git?.worktreeOf) continue;
    // The folder is named `<repo>-<short id>`, and the session's id ends in its short id.
    const short = basename(path).split("-").at(-1)!;
    const name = records.find((file) => file.endsWith(`-${short}.jsonl`));
    const events = name ? readRecord(join(sessionsDir(), name), () => {}) : [];
    const worktree = recordedWorktree(events);
    if (!name || !worktree || !samePath(worktree.path, path) || !samePath(worktree.repo, git.worktreeOf) || !samePath(git.root, path)) continue;
    entry.session = basename(name, ".jsonl");
    entry.ended = Boolean(lastEnd(events));
    entry.changed = git.branch !== worktree.branch || git.head !== worktree.startHead;
    entry.leftovers = (await worktreeLeftovers(path, worktree.startHead)) ?? null;
    entry.recordedBranch = worktree.branch;
  }
  return result;
}

/**
 * `qm worktrees`: the worktrees Quartermaster made for sessions (milestone
 * eight, ticket 07), one block each: its folder, branch and repository, the
 * session it was made for, and what is left in it beyond its start.
 * `json`: the same as an array of `WorktreeListingItem`, `[]` when there are none.
 */
export async function worktreesListing(json = false): Promise<string> {
  const found = await entries();
  if (json) return JSON.stringify(found.map(({ recordedBranch: _, ...item }) => item), null, 2) + "\n";
  if (found.length === 0) return `No worktrees in ${worktreesDir()}.\n`;
  const blocks = found.map((entry) => {
    const lines = [entry.path];
    if (!entry.gitWorktree) {
      lines.push("  not a git worktree any more: remove the folder by hand once you no longer need it");
      return lines.join("\n");
    }
    lines.push(`  branch ${entry.branch ?? "(detached HEAD)"}, worktree of ${entry.worktreeOf}`);
    if (entry.session === null) {
      lines.push("  session: none found");
    } else {
      lines.push(`  session ${entry.session} (${entry.ended ? "ended" : "not ended"})`);
      if (entry.changed) lines.push("  branch or HEAD changed; review required");
      if (entry.leftovers) lines.push(`  left in it: ${leftoversText(entry.leftovers, entry.recordedBranch!)}`);
    }
    return lines.join("\n");
  });
  return blocks.join("\n\n") + "\n";
}
