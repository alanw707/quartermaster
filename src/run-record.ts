import { FileOutputStore, outputsDir, sha256Of } from "./context/output-store.ts";
import type { SessionEvent, SessionRecord } from "./record.ts";
import { recoverRun, type Progress, type ReadStored } from "./studio.ts";

/**
 * How a Plan Run is recorded (#14). Its plan (up to 120 KB) is recorded as `desktop_plan` only when it changes,
 * and its workers' report (up to 64,000 characters) is kept in the session's Output Store; each `desktop_run`
 * then holds the rest of the run, naming the plan by `planSha256` and the report by `reportRef`. `recoverRun`
 * (studio.ts) rebuilds the whole run from them; an older record's `desktop_run`, a whole run, still reads.
 */

/** What this process last recorded of a run in each record: the plan's JSON and hash, the report and its ref. */
const told = new WeakMap<SessionRecord, { planJson?: string; planSha256?: string; report?: string; reportRef?: { sha256: string; chars: number } }>();

/** Record `run` as it stands: its plan when it changed since this record last had it, its report by reference. */
export function recordRun(record: SessionRecord, run: Progress): void {
  const { plan, report, ...rest } = run;
  let memo = told.get(record);
  if (!memo) told.set(record, memo = {});
  const planJson = JSON.stringify(plan);
  if (memo.planJson !== planJson) {
    const sha256 = sha256Of(planJson);
    record.append("desktop_plan", { id: run.id, sha256, plan });
    memo.planJson = planJson;
    memo.planSha256 = sha256;
  }
  if (report !== undefined && memo.report !== report) {
    const stored = new FileOutputStore(outputsDir(record.sessionId)).put(report);
    memo.report = report;
    memo.reportRef = { sha256: stored.sha256, chars: stored.chars };
  }
  record.append("desktop_run", { progress: rest, planSha256: memo.planSha256, ...(report !== undefined ? { reportRef: memo.reportRef } : {}) });
}

/** Reads a text the Output Store of session `sessionId` keeps, by SHA-256. */
export function storedOf(sessionId: string): ReadStored {
  let store: FileOutputStore | undefined;
  return (sha256) => sessionId ? (store ??= new FileOutputStore(outputsDir(sessionId))).get(sha256) : undefined;
}

/** The session a record's events are of, from its `session_start`. */
export function sessionOf(events: readonly SessionEvent[]): string {
  const start = events.find((event) => event.type === "session_start");
  return typeof start?.sessionId === "string" ? start.sessionId : "";
}

/** `recoverRun` over a record's events, its report read from that session's Output Store. */
export function recoverRecordedRun(events: readonly SessionEvent[]): Progress | undefined {
  return recoverRun(events, storedOf(sessionOf(events)));
}
