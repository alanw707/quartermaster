/**
 * The workers under a `delegate` card and the Combined view (milestone ten, tickets 05 to 07): the rows the
 * card lists and the words the Workers tab shows, worked out apart from the views so they can be tested.
 */
import { signal } from "@preact/signals";
import type { RestoredFile } from "../../src/checkpoints/restore.ts";
import { statusWords, type ListEntry } from "./session-list.ts";
import type { WorkerView } from "./sessions.ts";

export type { AcceptPlanView, CombinedFile, CombinedView, CombinedWorker, DelegateCall } from "../../src/serve/combined-api.ts";
export type { AcceptFile, WorkerConflict } from "../../src/workers/combined.ts";

/** The `delegate` call the Workers tab shows, picked from its card; the session's last call when none is. */
export const combinedCall = signal<{ chief: string; toolCallId: string } | undefined>(undefined);

/**
 * What the last accept or discard did, by chief and call: kept outside the view, which the drawer remounts
 * when the chief's record changes (as an accept changes it).
 */
export const combinedTold = signal<ReadonlyMap<string, string>>(new Map());

/** One worker as the card lists it. `state` names its look; `running` offers Cancel. */
export type WorkerRow = {
  id: string;
  job: number;
  model: string;
  state: string;
  words: string;
  running: boolean;
  /** What opening it needs: its id, and its brief (a worker opens in the past-session view). */
  entry: Pick<ListEntry, "id" | "status" | "brief">;
};

const LIVE_WORDS: Record<WorkerView["state"], string> = {
  running: "running",
  cancelling: "cancelling…",
  reported: "reported",
  stopped: "stopped at a limit",
  cancelled: "cancelled",
  failed: "ended without a full report",
};

/**
 * The workers of one call, by job: what the chief's live session knows of them (its stream's `worker_started`
 * and `worker_ended`, so Cancel is offered while one runs), else what the session list says. Pure.
 */
export function workerRows(chief: string, toolCallId: string, live: readonly WorkerView[], listed: readonly ListEntry[]): WorkerRow[] {
  const rows = new Map<string, WorkerRow>();
  for (const entry of listed) {
    if (entry.brief?.chief !== chief || entry.brief.toolCallId !== toolCallId) continue;
    const running = entry.live !== undefined && (entry.live.busy || entry.live.status === "waiting");
    const state = running ? "running" : entry.endReason === "reported" ? "reported" : (entry.endReason ?? entry.status);
    rows.set(entry.id, { id: entry.id, job: entry.brief.job, model: entry.model ?? "?", state, words: statusWords(entry), running: false, entry });
  }
  for (const worker of live) {
    if (worker.toolCallId !== toolCallId) continue;
    const known = rows.get(worker.workerId);
    rows.set(worker.workerId, {
      id: worker.workerId,
      job: worker.job,
      model: known?.model ?? worker.model,
      state: worker.state,
      words: LIVE_WORDS[worker.state],
      running: worker.state === "running",
      entry: known?.entry ?? { id: worker.workerId, status: "running", brief: { chief, toolCallId, job: worker.job } },
    });
  }
  return [...rows.values()].sort((a, b) => a.job - b.job);
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** What an accept did, in a line: "Accepted: 2 files applied, 1 left in conflict". */
export function acceptedWords(counts: { applied: number; conflict: number; skipped: number; changed: number }): string {
  const parts = [`${plural(counts.applied, "file")} applied`];
  if (counts.conflict > 0) parts.push(`${counts.conflict} left in conflict`);
  if (counts.skipped > 0) parts.push(`${counts.skipped} skipped`);
  if (counts.changed > 0) parts.push(`${counts.changed} changed meanwhile and left as ${counts.changed === 1 ? "it is" : "they are"}`);
  return `Accepted: ${parts.join(", ")}`;
}

/** An accept's outcome counted, as `acceptedWords` takes it. */
export function countFiles(files: readonly RestoredFile[]): { applied: number; conflict: number; skipped: number; changed: number } {
  const count = (result: RestoredFile["result"]) => files.filter((file) => file.result === result).length;
  return { applied: count("applied"), conflict: count("conflict"), skipped: count("skipped"), changed: count("changed") };
}

/** A worker's state as the Workers tab says it. */
export const STATE_WORDS: Record<"reported" | "stopped" | "cancelled" | "failed", string> = {
  reported: "reported",
  stopped: "stopped at a limit",
  cancelled: "cancelled",
  failed: "ended without a full report",
};
