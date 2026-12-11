import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sessionsDir } from "./paths.ts";

/**
 * Who is running a session: a file next to its record, `<id>.running`, naming
 * the process. A session writes it when it starts or is continued and removes
 * it when it ends. It is not part of the record (ADR-0003): it says nothing of
 * what was sent, only whether a process still has the record open.
 *
 * A record with no `session_end` is either running or was left by a qm that
 * stopped without ending it (a crash, a kill, a power cut). The mark tells
 * them apart: left behind by a process that is gone, the session can be
 * recovered (continue.ts). A record with no mark at all was written by a
 * version before the mark, or lost its process before the mark was written:
 * nothing holds it.
 */
export function runningMarkPath(sessionId: string): string {
  return join(sessionsDir(), `${sessionId}.running`);
}

export function markRunning(sessionId: string): void {
  mkdirSync(sessionsDir(), { recursive: true });
  writeFileSync(runningMarkPath(sessionId), JSON.stringify({ pid: process.pid }) + "\n");
}

export function unmarkRunning(sessionId: string): void {
  rmSync(runningMarkPath(sessionId), { force: true });
}

/** Whether a process with that id exists. A process id reused by another program reads as alive: the safe side. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // No permission to signal it still means it is there.
    return (error as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

/** The process running the session, by its mark: undefined when there is no mark or its process is gone. */
export function runningIn(sessionId: string): number | undefined {
  let pid: unknown;
  try {
    pid = JSON.parse(readFileSync(runningMarkPath(sessionId), "utf8"))?.pid;
  } catch {
    return undefined;
  }
  return typeof pid === "number" && Number.isInteger(pid) && pid > 0 && alive(pid) ? pid : undefined;
}
