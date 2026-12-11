/**
 * Self-update of an npm install (src/serve/update-api.ts): the core's update
 * state, from the session list's stream (`{ type: "update" }`), and the
 * banner's actions. Restart never stops a running turn by itself: when one
 * runs, the core refuses, and the banner asks whether to wait or go ahead.
 */
import { signal } from "@preact/signals";
import { ApiProblem, post } from "../api.ts";

export type UpdateState = {
  install: "npm" | "npx" | "npm-local" | "other";
  current: string;
  commit: string;
  latest: string | null;
  available: boolean;
  notes: string | null;
  checkedAt: string | null;
  canUpdate: boolean;
  applying: null | { state: "waiting"; running: number } | { state: "restarting" };
  failure: null | { version: string; message: string; log: string };
  /** Why the last restart did not go ahead, when the registry asked again did not confirm the version. */
  refused: null | { version: string; message: string };
};

/** The core's update state; null until the stream has told it. */
export const update = signal<UpdateState | null>(null);

/** How many sessions are running, when Restart was refused for them: the banner asks what to do. */
export const runningAsk = signal<number | null>(null);

/** The banner put away with Later, until the page is opened again or a newer version comes. */
export const laterFor = signal<string | null>(null);

/** What went wrong with the banner's last action. */
export const updateProblem = signal<string | null>(null);

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Restart to update: `when` left out asks the core first; "idle" waits for running sessions; "now" does not. */
export async function restartToUpdate(when?: "idle" | "now"): Promise<void> {
  updateProblem.value = null;
  try {
    await post("/api/update/apply", when ? { when } : {});
    runningAsk.value = null;
  } catch (error) {
    if (error instanceof ApiProblem && error.body.reason === "running") runningAsk.value = Number(error.body.running);
    // The state's `refused` says why, or the developer cancelled it.
    else if (error instanceof ApiProblem && (error.body.reason === "not-ready" || error.body.reason === "cancelled")) runningAsk.value = null;
    else updateProblem.value = messageOf(error);
  }
}

/** Run one of the banner's other actions (`cancel`, `dismiss`, `notes`, `log`), showing a failure. */
export async function updateAction(action: "cancel" | "dismiss" | "notes" | "log"): Promise<void> {
  updateProblem.value = null;
  runningAsk.value = null;
  try {
    const answer = await post(`/api/update/${action}`, {});
    if (action === "cancel" || action === "dismiss") update.value = answer;
  } catch (error) {
    updateProblem.value = messageOf(error);
  }
}

/** The page asks the core at most this often when the window comes back; the core checks only if its last check is an hour old. */
export const COME_BACK_THROTTLE_MS = 60 * 1000;

let lastComeBack = 0;

/**
 * Coming back to the window (focus, or shown again): ask the core to check
 * for a newer version if its last check is old. A new state comes on the
 * session list's stream, so the answer is not used; a failure is ignored.
 */
function onComeBack(): void {
  if (document.visibilityState !== "visible") return;
  const now = Date.now();
  if (now - lastComeBack < COME_BACK_THROTTLE_MS) return;
  lastComeBack = now;
  post("/api/update/check-if-stale", {}).catch(() => {});
}

if (typeof window !== "undefined" && typeof document !== "undefined") {
  window.addEventListener("focus", onComeBack);
  document.addEventListener("visibilitychange", onComeBack);
}
