import { readFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { CheckpointStore } from "./store.ts";

/**
 * What the checkpoints read from git (milestone eight): HEAD, the branch, the
 * main worktree, the dirty files, and the commits between two HEADs. Git is
 * only ever read here, never written: no branch, index, stash or ref of the
 * developer's is touched (ADR-0021).
 */

/** Run git in `cwd`; never throws. Optional locks are off, so a status never takes the index lock from the developer. */
export function git(cwd: string, args: string[]): { ok: boolean; stdout: string } {
  try {
    const run = Bun.spawnSync(["git", ...args], {
      cwd,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" },
    });
    return { ok: run.exitCode === 0, stdout: run.stdout.toString() };
  } catch {
    return { ok: false, stdout: "" };
  }
}

/** A folder's repository, as the checkpoints need it; undefined outside git. */
export type GitRepo = {
  /** The top of the worktree the folder is in. */
  top: string;
  /** The main worktree's folder: `top` itself unless the folder is in a linked worktree. */
  main: string;
};

/** The repository `cwd` is in, or undefined when it is in none (or git is not installed). */
export function gitRepo(cwd: string): GitRepo | undefined {
  const top = git(cwd, ["rev-parse", "--show-toplevel"]);
  if (!top.ok || top.stdout.trim() === "") return undefined;
  const topPath = resolve(top.stdout.trim());
  const common = git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const commonPath = common.ok ? resolve(common.stdout.trim()) : "";
  const main = commonPath && basename(commonPath) === ".git" ? dirname(commonPath) : topPath;
  return { top: topPath, main };
}

/** HEAD's commit, or null in a repository with no commit yet. */
export function headOf(cwd: string): string | null {
  const head = git(cwd, ["rev-parse", "--verify", "-q", "HEAD"]);
  return head.ok && head.stdout.trim() ? head.stdout.trim() : null;
}

/** The branch checked out, or null when HEAD is detached. */
export function branchOf(cwd: string): string | null {
  const branch = git(cwd, ["symbolic-ref", "--short", "-q", "HEAD"]);
  return branch.ok && branch.stdout.trim() ? branch.stdout.trim() : null;
}

/**
 * The paths `git status --porcelain=v2 -z` lists, relative to the top of the
 * worktree, in order. A rename lists both its new path and the old one (which
 * is gone). Ignore matches go only to the optional separate set.
 */
export function statusPaths(output: string, ignored?: Set<string>): string[] {
  const paths: string[] = [];
  const entries = output.split("\0");
  // The path follows this many space-separated fields, by entry kind.
  const fields: Record<string, number> = { "1": 8, "2": 9, u: 10, "?": 1, "!": 1 };
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    if (entry === "") continue;
    const count = fields[entry[0]!];
    if (count === undefined) continue;
    const path = splitAfter(entry, count);
    if (path && entry[0] === "!") ignored?.add(path);
    else if (path) paths.push(path);
    // A rename's or copy's original path is the next entry.
    if (entry[0] === "2" && i + 1 < entries.length) {
      const original = entries[++i];
      if (original) paths.push(original);
    }
  }
  return paths;
}

/** What follows the first `count` space-separated fields of `entry`. */
function splitAfter(entry: string, count: number): string | undefined {
  let at = 0;
  for (let n = 0; n < count; n++) {
    const space = entry.indexOf(" ", at);
    if (space < 0) return undefined;
    at = space + 1;
  }
  return entry.slice(at);
}

/** A dirty file at session start: its path relative to the session's folder, its content's SHA-256 (null: deleted), and whether its blob is stored. */
export type DirtyFile = { path: string; sha256: string | null; stored: boolean };

/** The `workspace` event's fields (milestone eight): the folder and, in git, HEAD, the branch, the main worktree when it is a linked one, and the dirty files. */
export type WorkspaceState = {
  cwd: string;
  git?: { head: string | null; branch: string | null; worktreeOf?: string };
  dirty: DirtyFile[];
};

const inside = (root: string, full: string) => {
  const rel = relative(root, full);
  return !(rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel));
};

/**
 * The folder's state for its `workspace` event: in a git repository, HEAD,
 * the branch, and every modified or untracked (not ignored) file inside the
 * folder, each hashed and its blob stored in `store`. Outside git, the folder alone.
 */
export function workspaceState(cwd: string, repo: GitRepo | undefined, store: CheckpointStore): WorkspaceState {
  if (!repo) return { cwd, dirty: [] };
  const sameFolder = (a: string, b: string) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);
  const state: WorkspaceState = {
    cwd,
    git: { head: headOf(cwd), branch: branchOf(cwd), ...(sameFolder(repo.top, repo.main) ? {} : { worktreeOf: repo.main }) },
    dirty: [],
  };
  // Run from the top with the folder as pathspec, so paths are the top's and only the folder's files are listed.
  const pathspec = relative(repo.top, resolve(cwd)).split(sep).join("/") || ".";
  const status = git(repo.top, ["status", "--porcelain=v2", "-z", "--untracked-files=all", "--", pathspec]);
  if (!status.ok) return state;
  const seen = new Set<string>();
  for (const path of statusPaths(status.stdout)) {
    const full = join(repo.top, path);
    if (!inside(resolve(cwd), full)) continue;
    const shown = relative(cwd, full).split(sep).join("/");
    if (seen.has(shown)) continue;
    seen.add(shown);
    let bytes: Buffer;
    try {
      bytes = readFileSync(full);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      // Gone (deleted, or a rename's old path): nothing to store.
      if (code === "ENOENT") state.dirty.push({ path: shown, sha256: null, stored: true });
      // A folder (a submodule) or a file that cannot be read is left out.
      continue;
    }
    state.dirty.push({ path: shown, ...store.keep(bytes) });
  }
  return state;
}

/** The commits in `to` that are not in `from`, newest first, at most `limit`; empty when git cannot tell (an object gone). */
export function commitsBetween(cwd: string, from: string, to: string, limit = 100): { sha: string; subject: string }[] {
  const log = git(cwd, ["log", `-n${limit}`, "--format=%H%x1f%s", `${from}..${to}`]);
  if (!log.ok) return [];
  return log.stdout
    .split("\n")
    .filter((line) => line.includes("\x1f"))
    .map((line) => {
      const [sha, subject] = line.split("\x1f");
      return { sha: sha!, subject: subject ?? "" };
    });
}
