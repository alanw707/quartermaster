import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CheckpointStore, sha256 } from "../src/checkpoints/store.ts";
import { gitRepo, headOf, readHead } from "../src/checkpoints/git.ts";
import { ShellScan } from "../src/checkpoints/shell-scan.ts";
import type { UndescribedTool } from "../src/tools/context.ts";

// The shell scan's speed-ups: files whose lstat is unchanged are not read again, past a cap untracked files
// are left unscanned, and HEAD is read from the git folder's files.

let root: string;
let work: string;
const saved = process.env.QM_HOME;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "qm-scan-cache-"));
  work = join(root, "work");
  mkdirSync(work);
  process.env.QM_HOME = join(root, "home");
});

afterEach(() => {
  if (saved === undefined) delete process.env.QM_HOME;
  else process.env.QM_HOME = saved;
  rmSync(root, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  const run = Bun.spawnSync(["git", "-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
}

function repository(): void {
  git(work, "init", "-q", "-b", "main");
  writeFileSync(join(work, "a.txt"), "a\n");
  git(work, "add", ".");
  git(work, "commit", "-q", "-m", "first");
}

const scanOf = (cap?: number) => {
  const repo = gitRepo(work)!;
  return new ShellScan(work, repo, CheckpointStore.forFolder(work, repo.main), undefined, cap);
};

/** Written with an old mtime, so the scan may remember its hash. */
const old = (path: string, text: string, secondsAgo = 60) => {
  writeFileSync(join(work, path), text);
  const at = Date.now() / 1000 - secondsAgo;
  utimesSync(join(work, path), at, at);
};

const fake = (run: () => void): UndescribedTool<any> => ({
  name: "shell", label: "Shell", parameters: {} as any,
  async execute() { run(); return { content: [], details: { exitCode: 0 } }; },
});

test("a remembered hash is used only while the file's lstat is unchanged", async () => {
  repository();
  old("u.txt", "one");
  const repo = gitRepo(work)!;
  const store = CheckpointStore.forFolder(work, repo.main);
  let kept = 0;
  const keep = store.keep.bind(store);
  store.keep = (bytes) => (kept++, keep(bytes));
  const scan = new ShellScan(work, repo, store);
  expect((await scan.snapshotAsync())!.files.get("u.txt")).toEqual({ sha256: sha256("one"), stored: true });
  expect(kept).toBe(1);
  // Unchanged: not read again.
  expect((await scan.snapshotAsync())!.files.get("u.txt")).toEqual({ sha256: sha256("one"), stored: true });
  expect(kept).toBe(1);
  // Same size, another content and another (still old) mtime: read again.
  old("u.txt", "two", 30);
  expect((await scan.snapshotAsync())!.files.get("u.txt")).toEqual({ sha256: sha256("two"), stored: true });
  // A change the command makes is found by the wrapped call, as without the cache.
  const result = await scan.wrap(fake(() => writeFileSync(join(work, "u.txt"), "six"))).execute("s1", {}, undefined);
  expect((result.details as any).changes).toEqual([{ path: "u.txt", before: sha256("two"), after: sha256("six"), by: "shell", stored: true }]);
});

test("a file just written is never trusted by its lstat: a same-size rewrite in the same moment is still seen", async () => {
  repository();
  const scan = scanOf();
  writeFileSync(join(work, "n.txt"), "aaa");
  const first = scan.snapshot()!;
  writeFileSync(join(work, "n.txt"), "bbb");
  const second = scan.snapshot()!;
  expect(first.files.get("n.txt")?.sha256).toBe(sha256("aaa"));
  expect(second.files.get("n.txt")?.sha256).toBe(sha256("bbb"));
});

test("past the cap untracked files are unscanned: the snapshot is not complete and their changes are not reported, others are", async () => {
  repository();
  for (const name of ["u1", "u2", "u3", "u4"]) writeFileSync(join(work, `${name}.txt`), name);
  const scan = scanOf(2);
  const before = (await scan.snapshotAsync())!;
  expect(before.complete).toBe(false);
  expect(before.listed).toBe(true);
  expect([...before.files.keys()].sort()).toEqual(["u1.txt", "u2.txt"]);
  expect([...before.unscanned!].sort()).toEqual(["u3.txt", "u4.txt"]);
  const result = await scan.wrap(fake(() => {
    writeFileSync(join(work, "a.txt"), "A\n");
    writeFileSync(join(work, "u1.txt"), "U1");
    writeFileSync(join(work, "u4.txt"), "U4");
  })).execute("s1", {}, undefined);
  const changes = ((result.details as any).changes as { path: string }[]).map((change) => change.path).sort();
  expect(changes).toEqual(["a.txt", "u1.txt"]);
});

test("under the cap a snapshot stays complete", async () => {
  repository();
  writeFileSync(join(work, "u1.txt"), "u1");
  const snapshot = (await scanOf(5).snapshotAsync())!;
  expect(snapshot.complete).toBe(true);
  expect(snapshot.unscanned).toBeUndefined();
});

test("snapshot and snapshotAsync agree", async () => {
  repository();
  writeFileSync(join(work, "a.txt"), "changed\n");
  old("u.txt", "u");
  const scan = scanOf();
  const sync = scan.snapshot()!;
  const async = (await scan.snapshotAsync())!;
  expect([...async.files]).toEqual([...sync.files]);
  expect(async.head).toBe(sync.head);
  expect(async.complete).toBe(sync.complete);
  expect([...async.sizes!]).toEqual([...sync.sizes!]);
});

// --- HEAD from the git folder's files ---

const revParse = (cwd: string) => {
  const run = Bun.spawnSync(["git", "rev-parse", "--verify", "-q", "HEAD"], { cwd, stdout: "pipe", stderr: "pipe" });
  return run.exitCode === 0 ? run.stdout.toString().trim() : null;
};

test("readHead agrees with git: unborn, a branch, packed refs, detached, a linked worktree and a subfolder", () => {
  git(work, "init", "-q", "-b", "main");
  expect(readHead(work)).toBeNull();
  expect(headOf(work)).toBeNull();
  writeFileSync(join(work, "a.txt"), "a\n");
  git(work, "add", ".");
  git(work, "commit", "-q", "-m", "first");
  expect(readHead(work)).toBe(revParse(work)!);
  git(work, "commit", "-q", "--allow-empty", "-m", "second");
  expect(readHead(work)).toBe(revParse(work)!);
  git(work, "pack-refs", "--all");
  expect(readHead(work)).toBe(revParse(work)!);
  git(work, "commit", "-q", "--allow-empty", "-m", "third");
  git(work, "pack-refs", "--all");
  expect(readHead(work)).toBe(revParse(work)!);
  git(work, "checkout", "-q", "--detach", "HEAD~1");
  expect(readHead(work)).toBe(revParse(work)!);
  git(work, "checkout", "-q", "main");
  mkdirSync(join(work, "sub"));
  expect(readHead(join(work, "sub"))).toBe(revParse(work)!);

  const linked = join(root, "linked");
  git(work, "worktree", "add", "-q", "-b", "side", linked, "HEAD~2");
  expect(readHead(linked)).toBe(revParse(linked)!);
  expect(readHead(linked)).not.toBe(readHead(work));
  git(linked, "commit", "-q", "--allow-empty", "-m", "on side");
  expect(readHead(linked)).toBe(revParse(linked)!);
  expect(headOf(linked)).toBe(revParse(linked));
});

test("readHead leaves GIT_DIR to git", () => {
  repository();
  const saved = process.env.GIT_DIR;
  process.env.GIT_DIR = join(work, ".git");
  try {
    expect(readHead(work)).toBeUndefined();
    expect(headOf(work)).toBe(revParse(work));
  } finally {
    if (saved === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = saved;
  }
});
