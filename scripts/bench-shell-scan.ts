/** bun scripts/bench-shell-scan.ts. Shell checkpoint cost without command execution. */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ShellScan } from "../src/checkpoints/shell-scan.ts";
import { gitRepo } from "../src/checkpoints/git.ts";
import { CheckpointStore, sha256 } from "../src/checkpoints/store.ts";
import { sandbox } from "../test/harness.ts";

const box = sandbox();
const git = (...args: string[]) => {
  const run = Bun.spawnSync(["git", "-C", box.work, ...args]);
  assert.equal(run.exitCode, 0, run.stderr.toString());
};
try {
  process.env.QM_HOME = box.home;
  git("init", "-q", "-b", "main");
  git("config", "core.autocrlf", "false");
  const write = (path: string, text: string) => writeFileSync(join(box.work, path), text);
  write(".gitignore", "build/\n");
  mkdirSync(join(box.work, "build"));
  for (let i = 0; i < 200; i++) {
    write("build/output " + i, "ignored\n");
    write("tracked " + i + ".txt", "base\n");
  }
  git("add", ".");
  git("-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "-qm", "base");
  const repo = gitRepo(box.work)!;
  const scan = new ShellScan(box.work, repo, CheckpointStore.forFolder(box.work, repo.main));
  const samples = { idle: [] as number[], changed: [] as number[] };
  for (let n = 0; n < 6; n++) {
    const start = performance.now();
    const before = scan.snapshot()!;
    assert.deepEqual(scan.changes(before, scan.snapshot()!), []);
    samples.idle.push(Math.round(performance.now() - start));
    const clean = scan.snapshot()!;
    for (let i = 0; i < 8; i++) write("tracked " + i + ".txt", "edited\n");
    for (let i = 0; i < 16; i++) write("created " + i + ".txt", "new\n");
    const changed = performance.now();
    const changes = scan.changes(clean, scan.snapshot()!);
    samples.changed.push(Math.round(performance.now() - changed));
    assert.equal(changes.length, 24);
    for (const file of changes) {
      const added = file.path.startsWith("created ");
      assert.equal(file.stored, true);
      assert.equal(file.before, added ? null : sha256("base\n"));
      assert.equal(file.after, sha256(added ? "new\n" : "edited\n"));
    }
    for (let i = 0; i < 8; i++) write("tracked " + i + ".txt", "base\n");
    for (let i = 0; i < 16; i++) await Bun.file(join(box.work, "created " + i + ".txt")).delete();
  }
  for (const [name, [warmup, ...runs]] of Object.entries(samples)) {
    console.log(JSON.stringify({ name, warmup, runs, medianMs: runs.toSorted((a, b) => a - b)[2] }));
  }
} finally {
  box.cleanup();
}
