import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { createWorktree, foldersGit, gitInfo, leftoversText, nothingLeft, removeWorktree, samePath, worktreeLeftovers } from "../src/workspace.ts";

/** `src/workspace.ts` against real git, on temporary repositories (milestone eight, ticket 07). */

let dir: string;
let repo: string;
let home: string | undefined;

function git(cwd: string, ...args: string[]): string {
  const run = Bun.spawnSync(["git", "-C", cwd, ...args], { stdout: "pipe", stderr: "pipe" });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
}

function commit(cwd: string, file: string, text: string, message: string) {
  writeFileSync(join(cwd, file), text);
  git(cwd, "add", file);
  git(cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", message);
}

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "qm-workspace-")));
  repo = join(dir, "project");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  commit(repo, "a.txt", "a\n", "first");
  home = process.env.QM_HOME;
  process.env.QM_HOME = join(dir, "home");
});

afterEach(() => {
  if (home === undefined) delete process.env.QM_HOME;
  else process.env.QM_HOME = home;
  // Worktrees hold the repository's files open on Windows only briefly; a retry clears them.
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

test("gitInfo: the branch and HEAD of a main checkout, nothing outside git", async () => {
  const info = await gitInfo(repo);
  expect(info).toBeDefined();
  expect(samePath(info!.root, repo)).toBe(true);
  expect(info!.branch).toBe("main");
  expect(info!.head).toBe(git(repo, "rev-parse", "HEAD"));
  expect(info!.worktreeOf).toBeUndefined();

  // A subfolder is in the same checkout.
  mkdirSync(join(repo, "sub"));
  expect(samePath((await gitInfo(join(repo, "sub")))!.root, repo)).toBe(true);

  const outside = join(dir, "plain");
  mkdirSync(outside);
  expect(await gitInfo(outside)).toBeUndefined();
  expect(await gitInfo(join(dir, "missing"))).toBeUndefined();
});

test("gitInfo: a detached HEAD has no branch; a repository with no commit has no HEAD", async () => {
  git(repo, "checkout", "-q", "--detach");
  expect((await gitInfo(repo))!.branch).toBeNull();

  const empty = join(dir, "empty");
  mkdirSync(empty);
  git(empty, "init", "-q", "-b", "main");
  const info = await gitInfo(empty);
  expect(info!.head).toBeNull();
  expect(info!.branch).toBe("main");
  await expect(createWorktree(empty, "abc123")).rejects.toThrow(/no commit yet/);
});

test("worktree setup explains dubious ownership without changing Git trust", async () => {
  // Git's test switch must be present when the child process starts.
  const script = `import { createWorktree } from "./src/workspace.ts"; await createWorktree(process.argv[1], "abc111")`;
  const result = Bun.spawnSync([process.execPath, "-e", script, repo], { env: { ...process.env,
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(dir, "no-global-config"), GIT_TEST_ASSUME_DIFFERENT_OWNER: "1",
  } });
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr.toString()).toMatch(/dubious ownership.*safe.directory/s);
});

test("worktree setup rejects files outside the session repository before checkout", async () => {
  await expect(createWorktree(repo, "abc222", [join(dir, "other", "index.ts")])).rejects.toThrow(/outside.*repository/);
  expect(existsSync(join(dir, "home", "worktrees"))).toBe(false);
});

test("worktree setup accepts files of a repository opened through a linked folder, and still refuses others", async () => {
  const link = join(dir, "linked");
  symlinkSync(repo, link, "junction");
  await expect(createWorktree(link, "abc333", [join(dir, "other", "index.ts")])).rejects.toThrow(/outside.*repository/);
  const made = await createWorktree(link, "abc444", ["src/not-there-yet.ts", join(link, "a.ts")]);
  expect(made.branch).toBe("qm/abc444");
});

test("createWorktree: a new branch from HEAD in <QM_HOME>/worktrees/<repo>-<id>, a worktree of the repository", async () => {
  const head = git(repo, "rev-parse", "HEAD");
  const made = await createWorktree(repo, "abc123");
  expect(made.path).toBe(join(dir, "home", "worktrees", "project-abc123"));
  expect(made.branch).toBe("qm/abc123");
  expect(samePath(made.repo, repo)).toBe(true);
  expect(made.startHead).toBe(head);
  expect(existsSync(join(made.path, "a.txt"))).toBe(true);

  const info = await gitInfo(made.path);
  expect(info!.branch).toBe("qm/abc123");
  expect(info!.head).toBe(head);
  expect(samePath(info!.worktreeOf!, repo)).toBe(true);

  // A worktree made from inside a worktree is still named after, and a worktree of, the main checkout.
  const second = await createWorktree(made.path, "def456");
  expect(basename(second.path)).toBe("project-def456");
  expect(samePath(second.repo, repo)).toBe(true);

  // Outside git, refused.
  const plain = join(dir, "plain");
  mkdirSync(plain);
  await expect(createWorktree(plain, "abc999")).rejects.toThrow(/not in a git repository/);
  // A name that is not letters, digits and dashes, refused before git runs.
  await expect(createWorktree(repo, "../x")).rejects.toThrow(/will not do/);
});

test("worktreeLeftovers counts commits beyond the start and uncommitted files", async () => {
  const made = await createWorktree(repo, "abc123");
  expect(await worktreeLeftovers(made.path, made.startHead)).toEqual({ commits: 0, uncommitted: 0 });
  expect(nothingLeft({ commits: 0, uncommitted: 0 })).toBe(true);

  writeFileSync(join(made.path, "a.txt"), "changed\n");
  mkdirSync(join(made.path, "new"));
  writeFileSync(join(made.path, "new", "b.txt"), "b\n");
  expect(await worktreeLeftovers(made.path, made.startHead)).toEqual({ commits: 0, uncommitted: 2 });

  git(made.path, "add", "-A");
  git(made.path, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "work");
  commit(made.path, "c.txt", "c\n", "more");
  const left = (await worktreeLeftovers(made.path, made.startHead))!;
  expect(left).toEqual({ commits: 2, uncommitted: 0 });
  expect(leftoversText(left, made.branch)).toBe("2 commits on qm/abc123");
  expect(leftoversText({ commits: 1, uncommitted: 3 }, "qm/x")).toBe("1 commit on qm/x, 3 uncommitted files");
  expect(nothingLeft(left)).toBe(false);

  // Commits made in the main checkout after the start are not the worktree's.
  commit(repo, "d.txt", "d\n", "elsewhere");
  expect((await worktreeLeftovers(made.path, made.startHead))!.commits).toBe(2);

  expect(await worktreeLeftovers(join(dir, "missing"), made.startHead)).toBeUndefined();
});

test("removeWorktree removes the worktree and its branch, and refuses a main checkout", async () => {
  const made = await createWorktree(repo, "abc123");
  expect(await removeWorktree(made.path, made.branch)).toEqual({ branchRemoved: true });
  expect(existsSync(made.path)).toBe(false);
  expect(git(repo, "branch", "--list", "qm/abc123")).toBe("");

  await expect(removeWorktree(repo)).rejects.toThrow(/main checkout/);

  // A worktree with changes: git itself refuses, and nothing is lost.
  const dirty = await createWorktree(repo, "def456");
  writeFileSync(join(dirty.path, "a.txt"), "changed\n");
  await expect(removeWorktree(dirty.path, dirty.branch)).rejects.toThrow();
  expect(existsSync(join(dirty.path, "a.txt"))).toBe(true);
});

test("foldersGit: each folder's branch, and for a worktree the repository it belongs to; null outside git (ticket 08)", async () => {
  const worktree = await createWorktree(repo, "abc123");
  const outside = join(dir, "plain");
  mkdirSync(outside);
  const upper = repo.toUpperCase();
  const facts = await foldersGit([repo, worktree.path, outside, join(dir, "missing"), upper]);
  expect(facts[repo]).toEqual({ branch: "main" });
  expect(facts[worktree.path]).toMatchObject({ branch: "qm/abc123", repo: "project" });
  expect(samePath(facts[worktree.path]!.worktreeOf!, repo)).toBe(true);
  expect(facts[outside]).toBeNull();
  expect(facts[join(dir, "missing")]).toBeNull();
  // The same folder in another case is asked once on Windows, and answered under both spellings.
  if (process.platform === "win32") expect(facts[upper]).toEqual({ branch: "main" });

  // Read again, a branch switched meanwhile shows.
  git(repo, "switch", "-q", "-c", "feature");
  expect((await foldersGit([repo]))[repo]).toEqual({ branch: "feature" });
});
