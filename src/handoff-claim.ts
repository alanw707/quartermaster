import { closeSync, mkdirSync, openSync, rmSync, statSync, writeSync } from "node:fs";
import { join } from "node:path";
import { sessionsDir } from "./paths.ts";

/**
 * One Handoff starts at most one session, across processes too: `qm run
 * --from` and the app can both reach the same Handoff. The check for an
 * earlier start and the write of the new record's `started_from` run while
 * this claim is held: a file next to the records, created only if it does
 * not exist. A start in another process waits for it, then checks again and
 * finds that session. The claim lasts only that synchronous step, so it is
 * not part of any record; one left by a start that died is taken over once stale.
 */
export function claimPath(sessionId: string): string {
  return join(sessionsDir(), `${sessionId}.start-claim`);
}

export type ClaimOptions = {
  /** How long to wait for another start's claim before giving up. */
  waitMs?: number;
  /** How old a claim must be to count as left behind. The step it guards takes milliseconds. */
  staleMs?: number;
};

/** Run `work`, which must not await, while holding the claim on starting from `sessionId`'s Handoff. */
export async function withHandoffClaim<T>(sessionId: string, work: () => T, options: ClaimOptions = {}): Promise<T> {
  const { waitMs = 5_000, staleMs = 10_000 } = options;
  const path = claimPath(sessionId);
  mkdirSync(sessionsDir(), { recursive: true });
  for (const deadline = Date.now() + waitMs; ; await Bun.sleep(20)) {
    if (take(path, staleMs)) break;
    if (Date.now() >= deadline) {
      throw new Error(`another start from the Handoff of session ${sessionId} is under way; try again in a moment`);
    }
  }
  try {
    return work();
  } finally {
    rmSync(path, { force: true });
  }
}

/** Create the claim; false when another holds it. A stale claim is removed and taken. */
function take(path: string, staleMs: number): boolean {
  try {
    const file = openSync(path, "wx");
    writeSync(file, `${process.pid}\n`);
    closeSync(file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  let age: number;
  try {
    age = Date.now() - statSync(path).mtimeMs;
  } catch {
    // Given back between the two calls: try again at once.
    return take(path, staleMs);
  }
  if (age < staleMs) return false;
  rmSync(path, { force: true });
  return take(path, staleMs);
}
