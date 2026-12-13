/** bun scripts/bench-worker-files.ts. One warmup and five timed reads of a Windows worker diff. */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { workerFiles } from "../src/workers/combined.ts";
import { sandbox } from "../test/harness.ts";

const box = sandbox();
const git = (...args: string[]) => {
  const result = Bun.spawnSync(["git", "-C", box.work, ...args]);
  assert.equal(result.exitCode, 0, result.stderr.toString());
  return result.stdout.toString().trim();
};
try {
  git("init", "-q", "-b", "main");
  git("config", "core.autocrlf", "false");
  const write = (path: string, content: string) => writeFileSync(join(box.work, path), content);
  for (let i = 0; i < 8; i++) write("tracked " + i + ".txt", "base\n");
  git("add", ".");
  git("-c", "user.name=test", "-c", "user.email=test@localhost", "commit", "-qm", "base");
  const base = git("rev-parse", "HEAD");
  for (let i = 0; i < 8; i++) write("tracked " + i + ".txt", "after\n");
  for (let i = 0; i < 16; i++) write("created " + i + ".txt", "new\n");
  const runs = [];
  for (let n = 0; n < 6; n++) {
    const start = performance.now();
    const files = await workerFiles(box.work, base);
    runs.push(Math.round(performance.now() - start));
    assert.equal(files.length, 24);
    assert.equal(files.filter((file) => file.base === null).length, 16);
    for (const file of files) {
      assert.equal(file.base && Buffer.from(file.base).toString(), file.path.startsWith("created ") ? null : "base\n");
      assert.equal(file.theirs && Buffer.from(file.theirs).toString(), file.base ? "after\n" : "new\n");
    }
  }
  const [warmupMs, ...samplesMs] = runs;
  console.log(JSON.stringify({ warmupMs, samplesMs, medianMs: samplesMs.slice().sort((a, b) => a - b)[2] }));
} finally {
  box.cleanup();
}
