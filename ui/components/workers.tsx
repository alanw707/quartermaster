/**
 * The workers of a `delegate` call (milestone ten, tickets 03 and 05), under its card in a live session: one
 * row per worker, with its job, model, where it works and how it stands; a running one has Cancel, which stops
 * it and keeps its worktree and record (its report says it was cancelled, with what it had).
 */
import type { LiveSession, WorkerView } from "../state/sessions.ts";

const STATES: Record<WorkerView["state"], string> = {
  running: "running",
  cancelling: "cancelling…",
  reported: "reported",
  stopped: "stopped at a limit",
  cancelled: "cancelled",
  failed: "ended without a full report",
};

export function DelegateWorkers({ session, toolCallId }: { session: LiveSession; toolCallId: string }) {
  const workers = [...session.workers.value.values()].filter((worker) => worker.toolCallId === toolCallId).sort((a, b) => a.job - b.job);
  if (workers.length === 0) return null;
  return (
    <ul class="delegate-workers">
      {workers.map((worker) => (
        <li key={worker.workerId} class={`worker ${worker.state}`} data-worker={worker.workerId}>
          <span class="job">{`Worker ${worker.job}`}</span>
          <code class="model">{`${worker.provider}/${worker.model}`}</code>
          <span class="where" title={worker.worktree?.path ?? "the chief's folder"}>
            {worker.worktree ? worker.worktree.branch : "read-only"}
          </span>
          <span class="state">{STATES[worker.state]}</span>
          {worker.state === "running" && (
            <button type="button" class="cancel-worker" title={`Cancel worker ${worker.job} (${worker.workerId}); its worktree and record are kept`} onClick={() => void session.cancelWorker(worker.workerId)}>
              Cancel
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}
