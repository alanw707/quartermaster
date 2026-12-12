import { createHash } from "node:crypto";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { qmHome } from "../paths.ts";
import { gitInfo, GitFailed, worktreesDir } from "../workspace.ts";
import type { EvalTask } from "./task.ts";

/**
 * A trial's clean worktree (milestone nine, ticket 07). Milestone eight's
 * `createWorktree` starts a session's worktree on a new branch from HEAD and
 * `removeWorktree` refuses one with changes; a trial needs neither: it starts
 * at the task's revision, detached (no branch to leave behind), and is removed
 * whatever the model left in it. So the git calls are made here, in the same
 * folder (`<home>/worktrees`, outside the repository) and the same way: git's
 * arguments as a list, nothing through a shell.
 */

async function git(cwd: string, args: string[]): Promise<{ code: number; out: string; err: string }> {
  const child = Bun.spawn(["git", "-C", cwd, ...args], { stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { code, out, err };
}

async function gitOk(cwd: string, args: string[]): Promise<string> {
  const run = await git(cwd, args);
  if (run.code !== 0) throw new GitFailed(`git ${args.join(" ")} failed in ${cwd}: ${run.err.trim() || `exit code ${run.code}`}`);
  return run.out.trim();
}

/** Where a git URL's clone is kept, cloned once and fetched when a revision is missing: `<home>/evals/repos/<hash>`. */
export function cloneDir(url: string): string {
  return join(qmHome(), "evals", "repos", createHash("sha256").update(url).digest("hex").slice(0, 16));
}

const hasCommit = async (repo: string, revision: string) => (await git(repo, ["cat-file", "-e", `${revision}^{commit}`])).code === 0;

/**
 * The repository a task's worktrees are made from, with the task's revision
 * in it: its own folder for a local repository, a bare clone for a git URL.
 * `GitFailed` when it is not a repository or the revision is not a commit in it.
 */
export async function taskRepo(task: Pick<EvalTask, "repo" | "remote" | "revision">): Promise<string> {
  let repo = task.repo;
  if (task.remote) {
    repo = cloneDir(task.repo);
    if (!existsSync(repo)) {
      mkdirSync(join(repo, ".."), { recursive: true });
      const clone = Bun.spawn(["git", "clone", "--bare", "--quiet", task.repo, repo], { stdout: "pipe", stderr: "pipe", stdin: "ignore" });
      const [err, code] = await Promise.all([new Response(clone.stderr).text(), clone.exited]);
      if (code !== 0) throw new GitFailed(`git clone ${task.repo} failed: ${err.trim() || `exit code ${code}`}`);
    } else if (!(await hasCommit(repo, task.revision))) {
      await gitOk(repo, ["fetch", "--quiet", "origin", "+refs/heads/*:refs/heads/*", "+refs/tags/*:refs/tags/*"]);
    }
  } else if (!(await gitInfo(repo))) {
    throw new GitFailed(`${repo} is not in a git repository`);
  }
  if (!(await hasCommit(repo, task.revision))) throw new GitFailed(`"${task.revision}" is not a commit in ${task.repo}`);
  return repo;
}

/** A folder name made of letters, digits and dashes. */
const safe = (text: string) => text.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "task";

/** Make a trial's worktree: `git worktree add --detach <home>/worktrees/eval-<name> <revision>`. Returns its folder. */
export async function addTrialWorktree(repo: string, revision: string, name: string): Promise<string> {
  const path = join(worktreesDir(), `eval-${safe(name)}`);
  mkdirSync(worktreesDir(), { recursive: true });
  await gitOk(repo, ["worktree", "add", "--detach", "--quiet", path, revision]);
  return path;
}

/**
 * Remove a trial's worktree with whatever it holds: `git worktree remove
 * --force`, then the folder if anything is left (a file a process still held),
 * and `git worktree prune` so the repository forgets it.
 */
export async function removeTrialWorktree(repo: string, path: string): Promise<void> {
  await git(repo, ["worktree", "remove", "--force", "--force", path]);
  for (let attempt = 1; existsSync(path) && attempt <= 20; attempt++) {
    try {
      rmSync(path, { recursive: true, force: true });
    } catch {
      Bun.sleepSync(100);
    }
  }
  await git(repo, ["worktree", "prune"]);
}
