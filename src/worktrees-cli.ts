import { existsSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { sessionsDir } from "./paths.ts";
import { lastEnd, readRecord } from "./record.ts";
import { gitInfo, leftoversText, samePath, recordedWorktree, worktreeFolders, worktreeLeftovers, worktreesDir } from "./workspace.ts";

/**
 * `qm worktrees`: the worktrees Quartermaster made for sessions (milestone
 * eight, ticket 07), one block each: its folder, branch and repository, the
 * session it was made for, and what is left in it beyond its start.
 */
export async function worktreesListing(): Promise<string> {
  const folders = worktreeFolders();
  if (folders.length === 0) return `No worktrees in ${worktreesDir()}.\n`;
  const records = existsSync(sessionsDir()) ? readdirSync(sessionsDir()).filter((name) => name.endsWith(".jsonl")) : [];
  const blocks: string[] = [];
  for (const path of folders) {
    const lines = [path];
    const git = await gitInfo(path);
    if (!git?.worktreeOf) {
      blocks.push([...lines, "  not a git worktree any more: remove the folder by hand once you no longer need it"].join("\n"));
      continue;
    }
    lines.push(`  branch ${git.branch ?? "(detached HEAD)"}, worktree of ${git.worktreeOf}`);
    // The folder is named `<repo>-<short id>`, and the session's id ends in its short id.
    const short = basename(path).split("-").at(-1)!;
    const name = records.find((file) => file.endsWith(`-${short}.jsonl`));
    const events = name ? readRecord(join(sessionsDir(), name), () => {}) : [];
    const worktree = recordedWorktree(events);
    if (!name || !worktree || !samePath(worktree.path, path) || !samePath(worktree.repo, git.worktreeOf) || !samePath(git.root, path)) {
      lines.push("  session: none found");
    } else {
      lines.push(`  session ${basename(name, ".jsonl")} (${lastEnd(events) ? "ended" : "not ended"})`);
      if (git.branch !== worktree.branch || git.head !== worktree.startHead) lines.push("  branch or HEAD changed; review required");
      const left = await worktreeLeftovers(path, worktree.startHead);
      if (left) lines.push(`  left in it: ${leftoversText(left, worktree.branch)}`);
    }
    blocks.push(lines.join("\n"));
  }
  return blocks.join("\n\n") + "\n";
}
