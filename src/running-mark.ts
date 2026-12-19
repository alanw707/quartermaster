import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isMainThread } from "node:worker_threads";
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
  writeFileSync(runningMarkPath(sessionId), ownMark());
}

export function unmarkRunning(sessionId: string): void {
  rmSync(runningMarkPath(sessionId), { force: true });
}

/** Whether a process with that id exists, whichever program it is. */
export function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // No permission to signal it still means it is there.
    return (error as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

/**
 * When this process started, in ms since the epoch, as the system would give it to within a second.
 * A Worker's `process.uptime()` counts from the Worker's own start (#104), so only the main thread
 * works it out, and passes it to each Worker it starts, in that Worker's own environment (history.ts).
 * It is never put in this process's environment, which every child inherits: a later process given
 * the same id (ids are reused) must never take an old start for its own. A main thread ignores and
 * drops any it inherited. A Worker given none knows no start, and its locks name the id alone: such a
 * lock is never called gone at all, so it is the safe side.
 */
const OWN_START: number | undefined = (() => {
  if (isMainThread) {
    delete process.env.QM_PROCESS_STARTED;
    return Math.round(Date.now() - process.uptime() * 1000);
  }
  const [pid, start] = (process.env.QM_PROCESS_STARTED ?? "").split(":").map(Number);
  return pid === process.pid && Number.isFinite(start) && start! > 0 ? start : undefined;
})();

/** When this process started, for a Worker's environment: call it before starting the Worker. */
export function processStarted(): string | undefined {
  return OWN_START === undefined ? undefined : process.pid + ":" + OWN_START;
}
/** How far two readings of one process's start may lie apart: the runtime's own start-up, and clock rounding. */
const SAME_START_MS = 10_000;
/** A start time looked up is kept this long: a session list asks about the same process many times over. */
const LOOKUP_KEPT_MS = 60_000;
const lookups = new Map<number, { at: number; startedAt: number | undefined }>();

/**
 * When the process with that id started, asked of the system: undefined when it cannot be told.
 * `since` is when the mark's process started. A lookup made before then, or in the same millisecond, may have been of whatever had the id
 * earlier, and is never used: it would call a qm that has just started some other program.
 *
 * Windows only. It keeps a process's creation time as it was at creation; elsewhere `ps` works the
 * start out from the clock as it is now, so a clock that was set since would make a running qm look
 * like another program. There the id alone decides.
 */
function startOf(pid: number, since: number, ask: (pid: number) => number | undefined): number | undefined {
  if (pid === process.pid && OWN_START !== undefined) return OWN_START;
  const kept = lookups.get(pid);
  if (kept && kept.at > since && Date.now() - kept.at < LOOKUP_KEPT_MS) return kept.startedAt;
  const at = Date.now();
  const startedAt = ask(pid);
  lookups.set(pid, { at, startedAt });
  return startedAt;
}

/** The system's own answer to when a process started. Replaceable in tests, which cannot make a process id be reused. */
export function systemStartOf(pid: number): number | undefined {
  if (process.platform !== "win32") return undefined;
  let startedAt: number | undefined;
  try {
    const command = ["powershell", "-NoProfile", "-NonInteractive", "-Command", `[DateTimeOffset]::new((Get-Process -Id ${pid}).StartTime).ToUnixTimeMilliseconds()`];
    const out = Bun.spawnSync(command, { stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 5000 }).stdout.toString().trim();
    const read = Number(out);
    if (out && Number.isFinite(read) && read > 0) startedAt = read;
  } catch {
    // No PowerShell here, or the process went meanwhile: it cannot be told.
  }
  return startedAt;
}

/**
 * The process running the session, by its mark: undefined when there is no mark or its process is gone.
 * A process id is reused, after a reboot above all, so the mark also says when its process started: a
 * live process with that id that started at another time is some other program, and holds nothing.
 * When the start cannot be told (always, off Windows), or the mark has none (versions before 0.4.2), the id alone decides,
 * and a reused one reads as alive: the safe side.
 */
export function runningIn(sessionId: string, ask: (pid: number) => number | undefined = systemStartOf): number | undefined {
  return runningAt(runningMarkPath(sessionId), ask);
}

/** As runningIn, for the mark at `path`: a caller given its own home reads marks there. */
export function runningAt(path: string, ask: (pid: number) => number | undefined = systemStartOf): number | undefined {
  let mark: { pid?: unknown; startedAt?: unknown } | undefined;
  try {
    mark = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
  return markedProcess(mark, ask);
}

/** This process, as a mark names it: its id and when it started. */
export function ownMark(): string {
  return JSON.stringify({ pid: process.pid, ...(OWN_START === undefined ? {} : { startedAt: OWN_START }) }) + "\n";
}

/**
 * Whether the process a lock file names is provably gone (#104): its id is not alive, or (on Windows) a live
 * process with that id started at another time. A lock that names no process (an older qm, an empty or
 * damaged file) is never called gone: its owner cannot be told, and may only be paused.
 */
export function lockOwnerGone(lock: string, ask: (pid: number) => number | undefined = systemStartOf): boolean {
  let mark: { pid?: unknown; startedAt?: unknown } | undefined;
  try {
    mark = JSON.parse(readFileSync(lock, "utf8"));
  } catch {
    return false;
  }
  const pid = mark?.pid;
  if (!(typeof pid === "number" && Number.isInteger(pid) && pid > 0) || typeof mark?.startedAt !== "number") return false;
  return markedProcess(mark, ask) === undefined;
}

/** The live process a mark names, or undefined when it is gone. See runningIn. */
function markedProcess(mark: { pid?: unknown; startedAt?: unknown } | undefined, ask: (pid: number) => number | undefined): number | undefined {
  const pid = mark?.pid;
  if (!(typeof pid === "number" && Number.isInteger(pid) && pid > 0 && processIsAlive(pid))) return undefined;
  if (typeof mark?.startedAt !== "number") return pid;
  const startedAt = startOf(pid, mark.startedAt, ask);
  return startedAt !== undefined && Math.abs(startedAt - mark.startedAt) > SAME_START_MS ? undefined : pid;
}
