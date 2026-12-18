import { readFileSync, statSync } from "node:fs";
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

/** `git` without blocking the event loop, which every session of `qm serve` shares. Never throws. */
export async function gitAsync(cwd: string, args: string[]): Promise<{ ok: boolean; stdout: string }> {
  try {
    const run = Bun.spawn(["git", ...args], {
      cwd,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" },
    });
    const [stdout, code] = await Promise.all([new Response(run.stdout).text(), run.exited]);
    return { ok: code === 0, stdout };
  } catch {
    return { ok: false, stdout: "" };
  }
}

/** HEAD's commit, or null in a repository with no commit yet. Read from the git folder's files when they are plain (`readHead`), else asked of git. */
export function headOf(cwd: string): string | null {
  const read = readHead(cwd);
  if (read !== undefined) return read;
  const head = git(cwd, ["rev-parse", "--verify", "-q", "HEAD"]);
  return head.ok && head.stdout.trim() ? head.stdout.trim() : null;
}

/*
 * HEAD without starting git (about 50 ms a call on Windows, several calls a turn): the
 * folder's git directory is found once (`.git`, a folder, or a linked worktree's `gitdir:`
 * file with its `commondir`); then each call reads its `HEAD`, the branch's loose ref and,
 * when the ref is packed, `packed-refs` (parsed again only when its stat changes). Anything
 * unusual (GIT_DIR and the like set, a reftable, a symbolic ref chain, a file that cannot
 * be read) is left to git.
 */
type GitDirs = { gitDir: string; commonDir: string };
const gitDirs = new Map<string, GitDirs | null>();
let packed: { path: string; stamp: string; refs: Map<string, string> } | undefined;
const SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

function findGitDirs(cwd: string): GitDirs | null {
  let dir = resolve(cwd);
  for (;;) {
    const dotGit = join(dir, ".git");
    const stat = statSync(dotGit, { throwIfNoEntry: false });
    if (stat?.isDirectory()) return withCommon(dotGit);
    if (stat?.isFile()) {
      const pointer = /^gitdir: (.+?)\s*$/.exec(readFileSync(dotGit, "utf8"));
      return pointer ? withCommon(resolve(dir, pointer[1]!)) : null;
    }
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

function withCommon(gitDir: string): GitDirs | null {
  let commonDir = gitDir;
  try {
    commonDir = resolve(gitDir, readFileSync(join(gitDir, "commondir"), "utf8").trim());
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return null;
  }
  // A reftable keeps its refs where plain files cannot read them.
  if (statSync(join(commonDir, "reftable"), { throwIfNoEntry: false })) return null;
  return { gitDir, commonDir };
}

function packedRef(commonDir: string, ref: string): string | null {
  const path = join(commonDir, "packed-refs");
  const stat = statSync(path, { throwIfNoEntry: false, bigint: true });
  if (!stat) return null;
  const stamp = [stat.ino, stat.size, stat.mtimeNs].join("/");
  if (packed?.path !== path || packed.stamp !== stamp) {
    const refs = new Map<string, string>();
    for (const line of readFileSync(path, "utf8").split("\n")) {
      const space = line.indexOf(" ");
      if (space > 0 && SHA.test(line.slice(0, space))) refs.set(line.slice(space + 1).trim(), line.slice(0, space));
    }
    packed = { path, stamp, refs };
  }
  return packed.refs.get(ref) ?? null;
}

/** HEAD's commit as the git folder's files say: null for a branch with no commit yet, undefined when git must be asked. */
export function readHead(cwd: string): string | null | undefined {
  if (process.env.GIT_DIR || process.env.GIT_WORK_TREE || process.env.GIT_COMMON_DIR) return undefined;
  try {
    let dirs = gitDirs.get(cwd);
    if (dirs === undefined) gitDirs.set(cwd, (dirs = findGitDirs(cwd)));
    if (!dirs) return undefined;
    let head: string;
    try {
      head = readFileSync(join(dirs.gitDir, "HEAD"), "utf8").trim();
    } catch {
      // The git folder moved or went: looked for again next time.
      gitDirs.delete(cwd);
      return undefined;
    }
    if (SHA.test(head)) return head;
    const ref = /^ref: (refs\/\S+)$/.exec(head)?.[1];
    if (!ref || ref.split("/").some((part) => part === "" || part === "." || part === "..")) return undefined;
    // Branches, tags and remotes are shared by every worktree; other refs (bisect) are the worktree's own.
    const base = /^refs\/(heads|tags|remotes)\//.test(ref) ? dirs.commonDir : dirs.gitDir;
    let loose: string | undefined;
    try {
      loose = readFileSync(join(base, ...ref.split("/")), "utf8").trim();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return undefined;
    }
    if (loose !== undefined) return SHA.test(loose) ? loose : undefined;
    return packedRef(dirs.commonDir, ref);
  } catch {
    return undefined;
  }
}

/** The branch checked out, or null when HEAD is detached. */
export function branchOf(cwd: string): string | null {
  const branch = git(cwd, ["symbolic-ref", "--short", "-q", "HEAD"]);
  return branch.ok && branch.stdout.trim() ? branch.stdout.trim() : null;
}

/**
 * The paths `git status --porcelain=v2 -z` lists, relative to the top of the
 * worktree, in order. A rename lists both its new path and the old one (which
 * is gone). Ignore matches go only to the optional separate set; untracked
 * paths are listed and also added to `untracked`.
 */
export function statusPaths(output: string, ignored?: Set<string>, untracked?: Set<string>): string[] {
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
    else if (path) {
      paths.push(path);
      if (entry[0] === "?") untracked?.add(path);
    }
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
