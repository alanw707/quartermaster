import { workerOutcome } from "./list-facts.ts";
import { join } from "node:path";
import { sessionsDir } from "../paths.ts";
import { readContinuationRecord, type SessionEvent, type SessionRecord } from "../record.ts";
import { runningIn } from "../running-mark.ts";
import { reportHeading } from "./jobs.ts";
import type { RunnerEvent } from "../events.ts";

type Started = Extract<RunnerEvent, { type: "worker_started" }>;

/** Reads only workers that started without a corresponding report envelope.
 * The chief's own dispatch record owns the worktree location and access.
 * A report is text, never a source of authority for changing a checkout. */
export function recoverLeadReports(record: SessionRecord, earlier: readonly SessionEvent[]) {
  return missingReports(earlier, record.sessionId, message => record.append("desktop_workers", { recovered: true, message }));
}

/** Read-only envelopes for a transferred lead. Never copy checkout authority. */
export function inheritedReports(record: SessionRecord, earlier: readonly SessionEvent[]): SessionEvent[] {
  const from = earlier.find(e => e.type === "started_from");
  if (!from?.liveLead || typeof from.sessionId !== "string" || !/^[\w-]+$/.test(from.sessionId) ||
      from.sessionId === record.sessionId || runningIn(from.sessionId) !== undefined) return [];
  let events: SessionEvent[];
  try { events = readContinuationRecord(join(sessionsDir(), from.sessionId + ".jsonl"), () => {}); }
  catch { return []; }
  const start = events[0];
  if (start?.sessionId !== from.sessionId || start.bot !== "quartermaster" || start.cwd !== earlier[0]?.cwd ||
      !events.some(e => e.type === "handoff" && e.liveSuccessor === record.sessionId)) return [];
  const recovered = missingReports(events, from.sessionId, message => ({
    type: "desktop_workers", seq: -1, time: "", message,
  }));
  return [...events.filter(e => e.type === "desktop_workers" || (e.type === "user_message" && e.by === "worker reports")), ...recovered];
}

function missingReports(earlier: readonly SessionEvent[], chief: string, envelope: (message: unknown) => SessionEvent) {
  const waiting = new Map<string, Started>();
  const sizes = new Map<string, number>();
  for (const event of earlier) {
    if (event.type === "lead_dispatch") {
      const job = event.job as Started;
      if (job?.type !== "worker_started" || typeof job.workerId !== "string" || !/^[\w-]+$/.test(job.workerId)) continue;
      waiting.set(job.workerId, job);
      sizes.set(job.toolCallId, Math.max(job.job, sizes.get(job.toolCallId) ?? 0));
    }
    if (event.type !== "desktop_workers") continue;
    const rows = (event.message as { details?: { workers?: { sessionId?: string }[] } })?.details?.workers;
    if (Array.isArray(rows)) for (const row of rows) if (row?.sessionId) waiting.delete(row.sessionId);
  }
  const recovered: SessionEvent[] = [];
  for (const job of waiting.values()) {
    const { workerId, toolCallId, provider, model, access, worktree } = job;
    if (runningIn(workerId) !== undefined) continue;
    let events: SessionEvent[];
    try { events = readContinuationRecord(join(sessionsDir(), workerId + ".jsonl"), () => {}); }
    catch { continue; }
    if (events[0]?.sessionId !== workerId || !events.some(e => e.type === "started_from" && e.kind === "brief" &&
      e.chief === chief && e.toolCallId === toolCallId && e.job === job.job)) continue;
    const report = events.find(e => e.type === "worker_report" && e.toolCallId === toolCallId && e.job === job.job);
    const groupSize = sizes.get(toolCallId)!;
    const end = events.at(-1);
    const outcome = workerOutcome(report, end?.type === "session_end" ? end.reason : undefined);
    const worker = { sessionId: workerId, job: job.job, provider, model, access, worktree,
      ok: outcome === "finished", cancelled: !report || (outcome === "stopped" && !report.stopped), stopped: report?.stopped,
      ...(!report ? { problem: "Stopped before a report was saved. Inspect any saved changes before continuing." } : {}) };
    const prefix = outcome === "stopped" && !report?.cancelled && !report?.stopped ? "Interrupted. This report may be incomplete.\n" : "";
    const text = reportHeading({ sessionId: workerId, job: job.job, provider, model, access }, groupSize) + "\n\n" + prefix +
      (typeof report?.text === "string" ? report.text : worker.problem ?? "No report text.");
    recovered.push(envelope({
      toolCallId, toolName: "delegate", content: [{ type: "text", text }], details: { groupSize, workers: [worker] },
    }));
  }
  return recovered;
}
