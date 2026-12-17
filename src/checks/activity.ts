import type { RunnerEvent } from "../events.ts";

/** Compute once for both the stream and reconnect snapshot. A check
 * only supplies its output at check_run, never infer progress from silence. */
export type CheckActivity = {
  names: string[];
  index: number;
  started: number;
  passed?: number;
  failed?: number;
  lastOutputAt?: number;
};

export function checkActivity(current: CheckActivity | undefined, event: RunnerEvent, now = Date.now()): CheckActivity | undefined {
  if (event.type === "checks_started") return { names: event.names, index: 0, started: now };
  if (event.type === "checks_ended") return undefined;
  if (event.type !== "check_run" || !current) return current;
  const next = { ...current, index: current.index + 1 };
  if (event.tail) next.lastOutputAt = now;
  if (event.tests?.length) {
    const passed = event.tests.filter(test => test.passed).length;
    next.passed = (current.passed ?? 0) + passed;
    next.failed = (current.failed ?? 0) + event.tests.length - passed;
  }
  return next;
}
