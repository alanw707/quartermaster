import { GitFailed } from "../workspace.ts";

/**
 * The evidence a writing Worker's report carries that the harness gathers itself (milestone ten, ticket 04):
 * the diff of its worktree against the commit it started from. Git runs with `Bun.spawn` and its arguments as a
 * list, as in workspace.ts: nothing passes through a shell.
 */

type Run = { code: number; out: string; err: string };

async function git(cwd: string, args: string[]): Promise<Run> {
  const child = Bun.spawn(["git", "-C", cwd, "-c", "core.quotepath=off", ...args], { stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { code, out, err };
}

const DIFF = ["--no-color", "--no-ext-diff", "--no-textconv"];

/**
 * Everything a worktree holds that `startHead` did not: `git diff <startHead>` (its commits and its working
 * files, tracked ones) followed by each untracked file not ignored, as a new file's diff. Empty when nothing
 * changed. `GitFailed` when git cannot say.
 */
export async function worktreeDiff(path: string, startHead: string): Promise<string> {
  const tracked = await git(path, ["diff", ...DIFF, startHead, "--"]);
  if (tracked.code !== 0) throw new GitFailed(`git diff ${startHead} failed in ${path}: ${tracked.err.trim() || `exit code ${tracked.code}`}`);
  const listed = await git(path, ["ls-files", "--others", "--exclude-standard", "-z"]);
  if (listed.code !== 0) throw new GitFailed(`git ls-files failed in ${path}: ${listed.err.trim() || `exit code ${listed.code}`}`);
  const untracked = listed.out.split("\0").filter(Boolean).sort();
  const added: string[] = [];
  for (const file of untracked) {
    // `--no-index` exits 1 when the files differ, which a new file always does.
    const one = await git(path, ["diff", ...DIFF, "--no-index", "--", "/dev/null", file]);
    if (one.code > 1) throw new GitFailed(`git diff --no-index failed for ${file} in ${path}: ${one.err.trim() || `exit code ${one.code}`}`);
    added.push(one.out);
  }
  return [tracked.out, ...added].filter((part) => part.length > 0).join("");
}
