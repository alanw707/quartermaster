import { closeSync, mkdirSync, openSync, renameSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { ownMark } from "./running-mark.ts";
import { randomBytes } from "node:crypto";
import { dirname } from "node:path";
/** Windows refuses a rename over, or a read of, a file another process has open for a moment. */
export const BUSY = new Set(["EPERM", "EACCES", "EBUSY"]);

/** Run `work`, trying again for a short while while Windows says the file is busy. */
export function patiently<T>(work: () => T): T {
  for (let attempt = 1; ; attempt++) {
    try {
      return work();
    } catch (error) {
      if (attempt >= 50 || !BUSY.has((error as NodeJS.ErrnoException).code ?? "")) throw error;
      Bun.sleepSync(10);
    }
  }
}

// Never remove a lock based on age: its owner may be paused or unusually slow.
// A lock left by a crashed process requires manual removal after checking its owner.
// The lock names its owner (running-mark.ts), so a recovery can prove that owner gone (#104).
const LOCK_WAIT_MS = 10_000;

function acquire(path: string, busy?: Error): string {
  mkdirSync(dirname(path), { recursive: true });
  const lock = `${path}.lock`;
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      const fd = openSync(lock, "wx");
      try { writeSync(fd, ownMark()); }
      catch (failed) {
        // A lock that names no owner can never be proved abandoned: never leave one behind.
        closeSync(fd);
        rmSync(lock, { force: true });
        throw Object.assign(new Error(`could not lock ${path}: writing ${lock} failed`), { cause: failed });
      }
      closeSync(fd);
      break;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (code !== "EEXIST" && !BUSY.has(code)) throw error;
      if (busy) throw busy;
      if (Date.now() > deadline) throw new Error(`could not lock ${path}: ${lock} is held. If no qm is running, remove it.`);
      Bun.sleepSync(5 + Math.floor(Math.random() * 10));
    }
  }
  return lock;
}

/** Long operations must not block the event loop waiting for another operation to finish. */
export async function tryFileLock<T>(path: string, busy: Error, work: () => Promise<T>): Promise<T> {
  const lock = acquire(path, busy);
  try {
    return await work();
  } finally {
    patiently(() => rmSync(lock, { force: true }));
  }
}

export function withFileLock<T>(path: string, work: () => T): T {
  const lock = acquire(path);
  try {
    return work();
  } finally {
    rmSync(lock, { force: true });
  }
}

export function replaceFile(path: string, text: string | Uint8Array, mode = 0o600): void {
  const temporary = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    writeFileSync(temporary, text, { mode, flag: "wx" });
    patiently(() => renameSync(temporary, path));
  } finally {
    rmSync(temporary, { force: true });
  }
}
