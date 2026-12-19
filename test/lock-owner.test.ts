import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lockOwnerGone, ownMark, processStarted } from "../src/running-mark.ts";
import { withFileLock } from "../src/file-update.ts";

const fromWorker = (env?: Record<string, string>) => new Promise<{ pid: number; startedAt?: number }>((resolve, reject) => {
  const worker = new Worker(new URL("./fixtures/lock-owner-worker.ts", import.meta.url).href, env ? { env } : {});
  worker.onmessage = event => { worker.terminate(); resolve(JSON.parse(event.data)); };
  worker.onerror = reject;
});

test("a lock taken in a Worker names this process's start, not the Worker's (#104)", async () => {
  await Bun.sleep(1500); // The Worker starts well after the process.
  const main = JSON.parse(ownMark());
  // As the history lane starts its Worker.
  expect(await fromWorker({ ...process.env as Record<string, string>, QM_PROCESS_STARTED: processStarted()! })).toEqual(main);
  // Given another process's start (a child inheriting its parent's environment), it is not taken.
  const other = await fromWorker({ ...process.env as Record<string, string>, QM_PROCESS_STARTED: `${process.pid + 1}:${main.startedAt}` });
  expect(other.startedAt === undefined || other.startedAt === main.startedAt).toBe(true);
  expect(other.pid).toBe(process.pid);
});

test("a lock's owner is gone only when provably so", () => {
  const dir = mkdtempSync(join(tmpdir(), "qm-owner-"));
  try {
    const lock = join(dir, "x.lock");
    // Held by this live process.
    withFileLock(join(dir, "x"), () => { expect(lockOwnerGone(lock)).toBe(false); });
    // Names no owner (an older qm), or a damaged one: never gone.
    for (const text of ["", "{", JSON.stringify({ pid: process.pid })]) {
      writeFileSync(lock, text);
      expect(lockOwnerGone(lock)).toBe(false);
    }
    // A process that has exited.
    const child = Bun.spawnSync([process.execPath, "-e", "console.log(process.pid)"]);
    writeFileSync(lock, JSON.stringify({ pid: Number(child.stdout.toString().trim()), startedAt: Date.now() }));
    expect(lockOwnerGone(lock)).toBe(true);
    // Its id alive but started at another time: another program (Windows tells starts apart).
    writeFileSync(lock, JSON.stringify({ pid: process.pid, startedAt: JSON.parse(ownMark()).startedAt - 60_000 }));
    expect(lockOwnerGone(lock, () => JSON.parse(ownMark()).startedAt)).toBe(true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
