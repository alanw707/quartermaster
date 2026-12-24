import { existsSync, lstatSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { qmHome } from "./paths.ts";
import type { SessionEvent } from "./record.ts";

/**
 * Git facts about a folder, and the worktrees Quartermaster makes for its
 * sessions (milestone eight, ticket 07). A session started "in a new
 * worktree" works in `<home>/worktrees/<repo>-<short id>`, outside the
 * repository so its files never show in the main checkout's searches, on a
 * new branch `qm/<short id>` from HEAD. Git runs with `Bun.spawn` and its
 * arguments as a list: nothing passes through a shell.
 */

/** A folder's place in git: `root` is its checkout's top folder; `worktreeOf` the main checkout when it is a linked worktree. */
export type GitInfo = {
  root: string;
  /** The branch checked out, e.g. "main"; null when HEAD is detached. */
  branch: string | null;
  /** The commit HEAD names; null in a repository with no commits yet. */
  head: string | null;
  /** The main checkout's folder when `root` is a linked worktree of it. */
  worktreeOf?: string;
};

/** A worktree made for a session, as its `session_start.worktree` records it. */
export type SessionWorktree = {
  /** The worktree's folder. */
  path: string;
  /** Its branch, `qm/<short id>`. */
  branch: string;
  /** The main checkout it is a worktree of. */
  repo: string;
  /** The commit it started from: what its leftovers are counted beyond. */
  startHead: string;
};

/** The worktree a record's `session_start` names, if it was started in one. */
export function recordedWorktree(events: readonly SessionEvent[]): SessionWorktree | undefined {
  const w = events.find((event) => event.type === "session_start")?.worktree as Partial<SessionWorktree> | undefined;
  if (!w || typeof w.path !== "string" || typeof w.branch !== "string" || typeof w.repo !== "string" || typeof w.startHead !== "string") return undefined;
  return { path: w.path, branch: w.branch, repo: w.repo, startHead: w.startHead };
}

/** What a worktree holds that its start did not: commits on its branch beyond the start, and files not committed. */
export type Leftovers = { commits: number; uncommitted: number };

export class GitFailed extends Error {}

type Run = { code: number; out: string; err: string };

async function git(cwd: string, args: string[]): Promise<Run> {
  const child = Bun.spawn(["git", "-C", cwd, ...args], { stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { code, out, err };
}

/** `git` that must succeed: its output, trimmed; `GitFailed` with git's own words otherwise. */
async function gitOk(cwd: string, args: string[]): Promise<string> {
  const run = await git(cwd, args);
  if (run.code !== 0) throw new GitFailed(`git ${args.join(" ")} failed in ${cwd}: ${run.err.trim() || `exit code ${run.code}`}`);
  return run.out.trim();
}

/** A path as git prints it (forward slashes on Windows), in this system's form. */
const native = (path: string) => resolve(path);

/** Whether two paths name the same folder: case does not matter on Windows. */
export function samePath(a: string, b: string): boolean {
  const norm = (p: string) => (process.platform === "win32" ? native(p).toLowerCase() : native(p));
  return norm(a) === norm(b);
}

/** Whether `path` is `folder` or inside it. */
export function isInside(path: string, folder: string): boolean {
  const norm = (p: string) => {
    const n = native(p).replace(/[\\/]+$/, "");
    return process.platform === "win32" ? n.toLowerCase() : n;
  };
  const p = norm(path);
  const f = norm(folder);
  return p === f || p.startsWith(f + "\\") || p.startsWith(f + "/");
}

/** `path` with its links followed, as far as it exists: git names a checkout opened through a link by its real folder. */
function unlinked(path: string): string {
  let there = native(path);
  while (!existsSync(there) && dirname(there) !== there) there = dirname(there);
  try {
    return join(realpathSync.native(there), relative(there, native(path)));
  } catch {
    return native(path);
  }
}

/**
 * The git facts of `cwd`: its checkout's top folder, branch and HEAD, and
 * the main checkout when it is a linked worktree (the first entry of
 * `git worktree list --porcelain`). Undefined outside git, or where `cwd` does not exist.
 */
export async function gitInfo(cwd: string, forWorktree = false): Promise<GitInfo | undefined> {
  if (!existsSync(cwd)) return undefined;
  const top = await git(cwd, ["rev-parse", "--show-toplevel"]);
  if (top.code !== 0) {
    if (forWorktree && /dubious ownership|safe\.directory/i.test(top.err)) {
      throw new GitFailed(`Git refused the repository due to dubious ownership. Verify its owner first. Only if you trust this checkout, use Git's safe.directory suggestion for this folder alone.\n${top.err.trim()}`);
    }
    if (forWorktree && top.err.trim() && !/not a git repository/i.test(top.err)) throw new GitFailed(top.err.trim());
    return undefined;
  }
  const root = native(top.out.trim());
  const [branch, head, list] = await Promise.all([
    git(cwd, ["symbolic-ref", "--short", "-q", "HEAD"]),
    git(cwd, ["rev-parse", "--verify", "-q", "HEAD"]),
    git(cwd, ["worktree", "list", "--porcelain"]),
  ]);
  const main = /^worktree (.+)$/m.exec(list.out)?.[1];
  return {
    root,
    branch: branch.code === 0 && branch.out.trim() ? branch.out.trim() : null,
    head: head.code === 0 && head.out.trim() ? head.out.trim() : null,
    ...(main && !samePath(main, root) ? { worktreeOf: native(main) } : {}),
  };
}

export async function delegationCheckout(cwd: string) {
  const info = await gitInfo(cwd, true);
  if (!info?.head || !info.branch || !samePath(info.root, cwd) || !samePath(realpathSync(cwd), cwd)) {
    throw new GitFailed("Open the target repository root on a named branch with a commit.");
  }
  return { root: info.root, branch: info.branch, head: info.head };
}

/** Whether `head` holds `earlier`: work was only added since. */
export async function buildsOn(cwd: string, earlier: string, head: string): Promise<boolean> {
  return earlier === head || (await git(cwd, ["merge-base", "--is-ancestor", earlier, head])).code === 0;
}

/** The folder Quartermaster's worktrees live in: `<home>/worktrees`. */
export function worktreesDir(): string {
  return join(qmHome(), "worktrees");
}

/**
 * Make a worktree for a session: `git worktree add -b qm/<shortId>
 * <home>/worktrees/<repo>-<shortId> HEAD`, from `repoCwd`'s HEAD. `repo` is
 * the main checkout's folder name, also when `repoCwd` is itself a worktree.
 * `GitFailed` outside git, in a repository with no commit, or when git refuses.
 */
export async function createWorktree(repoCwd: string, shortId: string, files: readonly string[] = [], target?: Pick<GitInfo, "root" | "branch" | "head">): Promise<SessionWorktree> {
  if (!/^[A-Za-z0-9_-]+$/.test(shortId)) throw new GitFailed(`"${shortId}" will not do as a worktree's name`);
  const info = await gitInfo(repoCwd, true);
  if (!info) throw new GitFailed(`${repoCwd} is not in a git repository`);
  if (!info.head) throw new GitFailed(`the repository at ${info.root} has no commit yet to start a worktree from`);
  if (target && (target.head !== info.head || target.root !== info.root || target.branch !== info.branch)) {
    throw new GitFailed("The confirmed destination changed before worktree creation.");
  }
  for (const file of files) {
    const target = resolve(repoCwd, file);
    if (!isInside(target, info.root) && !isInside(unlinked(target), unlinked(info.root))) {
      throw new GitFailed(`Write target ${file} is outside the session repository ${info.root}. Start a session in the target repository and delegate there.`);
    }
  }
  const repo = info.worktreeOf ?? info.root;
  const path = join(worktreesDir(), `${basename(repo)}-${shortId}`);
  const branch = `qm/${shortId}`;
  await gitOk(repoCwd, ["worktree", "add", "-b", branch, path, info.head]);
  return { path, branch, repo, startHead: info.head };
}

/**
 * What a worktree holds that its start did not: the commits on HEAD beyond
 * `startHead`, and the files `git status` lists (untracked ones included).
 * Undefined when the folder is gone or no longer a checkout.
 */
export async function worktreeLeftovers(path: string, startHead: string): Promise<Leftovers | undefined> {
  if (!existsSync(path) || !(await gitInfo(path))) return undefined;
  const [commits, status] = await Promise.all([
    gitOk(path, ["rev-list", "--count", `${startHead}..HEAD`]),
    git(path, ["status", "--porcelain", "-z", "--untracked-files=all", "--ignored=matching"]),
  ]);
  if (status.code !== 0) throw new GitFailed(`git status failed in ${path}: ${status.err.trim()}`);
  // Each entry ends in NUL; a rename's entry is followed by its old path, also NUL-ended.
  const entries = status.out.split("\0").filter(Boolean);
  let uncommitted = 0;
  for (let i = 0; i < entries.length; i++) {
    uncommitted++;
    if (/^[RC]/.test(entries[i]!)) i++;
  }
  return { commits: Number(commits), uncommitted };
}

/** Nothing left: no commits beyond the start and nothing uncommitted. */
export const nothingLeft = (left: Leftovers) => left.commits === 0 && left.uncommitted === 0;

/** "2 commits on qm/abc123, 1 uncommitted file": what a worktree still holds, said plainly; "nothing" for none. */
export function leftoversText(left: Leftovers, branch: string): string {
  const parts = [
    ...(left.commits > 0 ? [`${left.commits} ${left.commits === 1 ? "commit" : "commits"} on ${branch}`] : []),
    ...(left.uncommitted > 0 ? [`${left.uncommitted} uncommitted ${left.uncommitted === 1 ? "file" : "files"}`] : []),
  ];
  return parts.length > 0 ? parts.join(", ") : "nothing";
}

/**
 * Remove a session's worktree, called only on the developer's yes:
 * `git worktree remove` (which itself refuses a worktree with changes), then
 * its branch with `git branch -d`, which keeps a branch not merged. Returns
 * whether the branch went too. `force`: a Worker's work discarded on the
 * developer's yes (milestone ten, ticket 06): `--force` removes the worktree
 * with its changes, and `git branch -D` the branch, merged or not.
 */
export async function removeWorktree(path: string, branch?: string, { force = false }: { force?: boolean } = {}): Promise<{ branchRemoved: boolean }> {
  const info = await gitInfo(path);
  if (!info) throw new GitFailed(`${path} is not a git worktree`);
  if (!info.worktreeOf) throw new GitFailed(`${path} is a main checkout, not a worktree`);
  const repo = info.worktreeOf;
  await gitOk(repo, ["worktree", "remove", ...(force ? ["--force"] : []), path]);
  if (!branch) return { branchRemoved: false };
  const removed = await git(repo, ["branch", force ? "-D" : "-d", branch]);
  return { branchRemoved: removed.code === 0 };
}

/** The folders in `<home>/worktrees`, by full path. */
export function worktreeFolders(): string[] {
  const dir = worktreesDir();
  if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return [];
  return readdirSync(dir)
    .map((name) => join(dir, name))
    .filter((path) => lstatSync(path, { throwIfNoEntry: false })?.isDirectory());
}

/** The short id a session's worktree is named by: the random end of its id (`20261211-093000-a1b2c3` → `a1b2c3`). */
export function shortIdOf(sessionId: string): string {
  return sessionId.split("-").at(-1)!;
}

/**
 * What a sidebar folder group's heading says of git (milestone eight, ticket
 * 08): the branch checked out (null when HEAD is detached), and for a linked
 * worktree the main checkout's folder (`worktreeOf`) and its name (`repo`).
 */
export type FolderGit = { branch: string | null; worktreeOf?: string; repo?: string };

/** A folder's `GitInfo` as its heading shows it. */
export function folderGitOf(info: GitInfo): FolderGit {
  return { branch: info.branch, ...(info.worktreeOf ? { worktreeOf: info.worktreeOf, repo: basename(info.worktreeOf) } : {}) };
}

/**
 * The git facts of each folder, keyed by the folder as given (each asked of
 * git once, case aside on Windows); null for a folder outside git or gone.
 * Read when asked, never polled: a branch switched outside Quartermaster
 * shows the next time they are read.
 */
export async function foldersGit(folders: readonly string[]): Promise<Record<string, FolderGit | null>> {
  const key = (folder: string) => (process.platform === "win32" ? folder.toLowerCase() : folder);
  const asked = new Map<string, Promise<FolderGit | null>>();
  for (const folder of folders) {
    if (!asked.has(key(folder))) asked.set(key(folder), gitInfo(folder).then((info) => (info ? folderGitOf(info) : null), () => null));
  }
  const out: Record<string, FolderGit | null> = {};
  await Promise.all(folders.map(async (folder) => (out[folder] = await asked.get(key(folder))!)));
  return out;
}
