import { closeSync, mkdirSync, openSync, rmSync, statSync, writeSync } from "node:fs";
import { join } from "node:path";
import { BUSY } from "./file-update.ts";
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
export function withHandoffClaim<T>(sessionId: string, work: () => T, options: ClaimOptions = {}): Promise<T> {
  return withClaim(claimPath(sessionId), `another start from the Handoff of session ${sessionId} is under way; try again in a moment`, work, options);
}

/**
 * The same claim for continuing an ended session (ticket 06 of milestone
 * four): the check that the record still ends in `session_end` and the write
 * of `session_resumed` run while it is held, so of two continues at once, in
 * one process or two, only one wins and the other finds the session running.
 */
export function continueClaimPath(sessionId: string): string {
  return join(sessionsDir(), `${sessionId}.continue-claim`);
}

/** Run `work`, which must not await, while holding the claim on continuing `sessionId`. */
export function withContinueClaim<T>(sessionId: string, work: () => T, options: ClaimOptions = {}): Promise<T> {
  return withClaim(continueClaimPath(sessionId), `another continue of session ${sessionId} is under way; try again in a moment`, work, options);
}

/** Run `work` while holding the claim file at `path`; `busy` is the error when it cannot be had in time. */
async function withClaim<T>(path: string, busy: string, work: () => T, options: ClaimOptions): Promise<T> {
  const { waitMs = 5_000, staleMs = 10_000 } = options;
  mkdirSync(sessionsDir(), { recursive: true });
  for (const deadline = Date.now() + waitMs; ; await Bun.sleep(20)) {
    if (take(path, staleMs, deadline)) break;
    if (Date.now() >= deadline) throw new Error(busy);
  }
  try {
    return work();
  } finally {
    rmSync(path, { force: true });
  }
}

/**
 * Create the claim; false when another holds it. A stale claim is removed and taken.
 * Windows says `EPERM`, not `EEXIST`, while another process is removing its claim:
 * that is waited out too, and reported as itself if it lasts to `deadline`.
 */
function take(path: string, staleMs: number, deadline: number): boolean {
  try {
    const file = openSync(path, "wx");
    writeSync(file, `${process.pid}\n`);
    closeSync(file);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "";
    if (BUSY.has(code) && Date.now() < deadline) return false;
    if (code !== "EEXIST") throw error;
  }
  let age: number;
  try {
    age = Date.now() - statSync(path).mtimeMs;
  } catch {
    // Given back between the two calls: try again at once.
    return take(path, staleMs, deadline);
  }
  if (age < staleMs) return false;
  rmSync(path, { force: true });
  return take(path, staleMs, deadline);
}
