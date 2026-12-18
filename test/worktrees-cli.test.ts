import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { worktreesListing } from "../src/worktrees-cli.ts";
import { createWorktree } from "../src/workspace.ts";

let dir: string;
let home: string | undefined;
function git(cwd: string, ...args: string[]) {
  const result = Bun.spawnSync(["git", "-C", cwd, ...args], { stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return result.stdout.toString().trim();
}

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "qm-worktrees-cli-")));
  home = process.env.QM_HOME;
  process.env.QM_HOME = join(dir, "home");
});
afterEach(() => {
  if (home === undefined) delete process.env.QM_HOME;
  else process.env.QM_HOME = home;
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

test("JSON listing includes each folder's git and session fields", async () => {
  const repo = join(dir, "repo");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  await Bun.write(join(repo, "file"), "data");
  git(repo, "add", "file");
  git(repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "first");
  const made = await createWorktree(repo, "abc123");

  const result = JSON.parse(await worktreesListing(true));
  expect(result).toEqual([{
    path: made.path, gitWorktree: true, branch: "qm/abc123", worktreeOf: repo,
    session: null, ended: null, changed: false, leftovers: null,
  }]);
});

test("JSON listing of an empty worktrees folder is an empty array", async () => {
  expect(await worktreesListing(true)).toBe("[]\n");
});

test("the plain listing of an empty worktrees folder ends in a newline, not an escaped one", async () => {
  const text = await worktreesListing();
  expect(text).toEndWith(".\n");
  expect(text).not.toContain("\\n");
});

test("the plain listing names the folder's branch and finds no session for it", async () => {
  const repo = join(dir, "repo");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  await Bun.write(join(repo, "file"), "data");
  git(repo, "add", "file");
  git(repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "first");
  const made = await createWorktree(repo, "def456");
  expect(await worktreesListing()).toBe(`${made.path}\n  branch qm/def456, worktree of ${repo}\n  session: none found\n`);
});
