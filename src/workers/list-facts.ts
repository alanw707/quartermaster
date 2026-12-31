import type { SessionEvent } from "../record.ts";

export type WorkerFacts = { changedFiles?: number; failed?: true; reviewedWorkers?: string[] };

/** Never index report text, diffs or the contents of accepted files. */
export function workerFact(event: SessionEvent): SessionEvent | undefined {
  const { type, seq, time, workerId } = event;
  if (type === "worker_report") return { type, seq, time, changedFiles: event.changedFiles, failed: event.failed, ...(event.stopped || event.cancelled ? { stopped: true } : {}) };
  if (type === "worker_discarded") return { type, seq, time, workerId };
  if (type === "worker_accepted") {
    const applied = Array.isArray(event.files) && event.files.length > 0 && event.files.every(file => file?.result === "applied");
    return { type, seq, time, workerId, applied };
  }
  if (type === "assistant_message") return { type, seq, time, failed: (event.message as { stopReason?: string } | undefined)?.stopReason === "error" };
}

export function workerFacts(events: readonly SessionEvent[], worker: boolean): WorkerFacts {
  const facts: WorkerFacts = {};
  const reviewed = new Set<string>();
  for (const event of events) {
    if (event.type === "worker_report" && typeof event.changedFiles === "number") {
      facts.changedFiles = event.changedFiles;
      if (event.failed) facts.failed = true;
    }
    if (!worker && (event.type === "user_message" || event.type === "assistant_message")) {
      if (event.failed || (event.message as { stopReason?: string } | undefined)?.stopReason === "error") facts.failed = true;
      else delete facts.failed;
    }
    if (typeof event.workerId !== "string") continue;
    if (event.type === "worker_discarded" || (event.type === "worker_accepted" && (event.applied ?? workerFact(event)?.applied))) reviewed.add(event.workerId);
  }
  if (reviewed.size) facts.reviewedWorkers = [...reviewed];
  return facts;
}
