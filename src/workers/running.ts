import type { Access } from "./jobs.ts";

/**
 * A chief's workers running now (milestone ten, ticket 05): what the app lists under a `delegate` card, and
 * how the developer cancels one. A worker joins when it starts and leaves once it has reported.
 */

/** A running worker as the app sees it. */
export type WorkerActivity = {
  brief: string;
  started: number;
  action: string;
  steps: number;
  tokens?: number;
  completedSteps?: number;
  reply: string;
  output: string;
};

export type RunningWorker = {
  activity?: WorkerActivity;
  workerId: string;
  /** The chief's `delegate` call it belongs to. */
  toolCallId: string;
  job: number;
  provider: string;
  model: string;
  access: Access;
  worktree?: { path: string; branch: string; startHead: string };
  /** Whether the developer has cancelled it and it is finishing. */
  cancelling: boolean;
};

/** What cancelling asked for did: `cancelled`, `already` (cancelled before and still finishing), `unknown` (no such running worker). */
export type CancelOutcome = "cancelled" | "already" | "unknown";

export class RunningWorkers {
  private readonly running = new Map<string, RunningWorker & { cancel: () => void; steer?: (text: string) => void }>();

  add(worker: Omit<RunningWorker, "cancelling">, cancel: () => void, steer?: (text: string) => void): void {
    this.running.set(worker.workerId, { ...worker, cancelling: false, cancel, steer });
  }

  update(workerId: string, activity: WorkerActivity) {
    const worker = this.running.get(workerId);
    if (worker) worker.activity = activity;
  }

  remove(workerId: string): void {
    this.running.delete(workerId);
  }

  /** The workers running now, in the order they started. */
  list(): RunningWorker[] {
    return [...this.running.values()].map(({ cancel: _cancel, steer: _steer, ...worker }) => ({ ...worker }));
  }

  steer(workerId: string, text: string): boolean {
    const worker = this.running.get(workerId);
    if (!worker?.steer || worker.cancelling) return false;
    worker.steer(text);
    return true;
  }

  /** Cancel one: its turn stops as an interrupt stops it, and it reports what it had. */
  cancel(workerId: string): CancelOutcome {
    const worker = this.running.get(workerId);
    if (!worker) return "unknown";
    if (worker.cancelling) return "already";
    worker.cancelling = true;
    worker.cancel();
    return "cancelled";
  }
}
