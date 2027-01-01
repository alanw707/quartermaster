import type { SessionEvent } from "../record.ts";

export type WorkerFacts = { changedFiles?: number; failed?: true; reviewedWorkers?: string[]; route?: WorkerRoute };
export type WorkerRoute = { name: string; strength: string; reason: string; model: string };

export function workerRoute(value: unknown): WorkerRoute | undefined {
  if (!value || typeof value !== "object" || !("name" in value && "strength" in value && "reason" in value && "model" in value)) return;
  const { name, strength, reason, model } = value;
  if (typeof name !== "string" || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(name) || typeof model !== "string" || model.length > 200 ||
      typeof strength !== "string" || !["fast", "standard", "strong"].includes(strength) || typeof reason !== "string" ||
      !/^(fast|standard|strong|job|profile pin|models\.pin|role [\w-]+|chief fallback: (model listing failed|no suitable model))$/.test(reason)) return;
  return { name, strength, reason, model };
}

/** Older interrupted workers only recorded the reason on session_end. */
export function workerOutcome(report: SessionEvent | undefined, endReason?: unknown) {
  if (!report) return "incomplete";
  if (report.stopped || report.cancelled || endReason === "interrupt" || endReason === "cancelled" ||
      endReason === "interrupted_twice" || endReason === "app_closed") return "stopped";
  return report.failed ? "failed" : "finished";
}

export function reviewDecision(event: SessionEvent) {
  if (event.type === "worker_discarded") return "discarded";
  if (event.type !== "worker_accepted") return;
  const applied = Array.isArray(event.files)
    ? event.files.length > 0 && event.files.every(file => file?.result === "applied")
    : event.applied === true;
  if (applied) return "accepted";
}

/** Never index report text, diffs or the contents of accepted files. */
export function workerFact(event: SessionEvent): SessionEvent | undefined {
  const { type, seq, time, workerId } = event;
  if (type === "worker_report") return { type, seq, time, changedFiles: event.changedFiles, failed: event.failed, ...(event.stopped || event.cancelled ? { stopped: true } : {}) };
  if (type === "worker_discarded") return { type, seq, time, workerId };
  if (type === "worker_accepted") {
    const applied = reviewDecision(event) === "accepted";
    return { type, seq, time, workerId, applied };
  }
  if (type === "assistant_message") return { type, seq, time, failed: (event.message as { stopReason?: string } | undefined)?.stopReason === "error" };
}

export function workerFacts(events: readonly SessionEvent[], worker: boolean): WorkerFacts {
  const facts: WorkerFacts = {};
  const reviewed = new Set<string>();
  for (const event of events) {
    if (worker && event.type === "session_start") {
      const route = workerRoute(event.agent ?? event.route);
      if (route) facts.route = route;
    }
    if (event.type === "worker_report" && typeof event.changedFiles === "number") {
      facts.changedFiles = event.changedFiles;
      if (event.failed) facts.failed = true;
      else delete facts.failed;
    }
    if (!worker && (event.type === "user_message" || event.type === "assistant_message")) {
      if (event.failed || (event.message as { stopReason?: string } | undefined)?.stopReason === "error") facts.failed = true;
      else delete facts.failed;
    }
    if (typeof event.workerId !== "string") continue;
    if (reviewDecision(event)) reviewed.add(event.workerId);
  }
  if (reviewed.size) facts.reviewedWorkers = [...reviewed];
  return facts;
}
