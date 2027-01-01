/**
 * A worker a `delegate` call started (milestone ten, tickets 03 and 05), as its card lists it: running, cancelling,
 * or how it ended. Cancel is offered while it runs.
 */
export type WorkerView = {
  route?: import("../../src/workers/list-facts.ts").WorkerRoute;
  activity?: import("../../src/workers/running.ts").WorkerActivity;
  workerId: string;
  toolCallId: string;
  job: number;
  provider: string;
  model: string;
  access: "read" | "write";
  worktree?: { path: string; branch: string; startHead: string };
  state: "running" | "cancelling" | "reported" | "stopped" | "cancelled" | "failed";
};

/** A context window a model offers (ADR-0018). */
export type ContextWindow = { tokens: number; source: string };

/** What a session's next request is sent with, and what its model offers (`modelChoice` in src/runner.ts; ADR-0018). */
export type ModelChoice = {
  provider: string;
  model: string;
  wire: string;
  thinking: string;
  contextLimit: ContextWindow | null;
  thinkingLevels: string[];
  contextWindows: ContextWindow[];
  /** The role the model is in effect for (milestone twelve); absent after the developer's own pick. */
  role?: string;
  /** Every role the session's settings map, through the pin when there is one (absent from an older core). */
  roles?: { role: string; provider: string; model: string }[];
  pin?: string | null;
  auto?: "economy" | "balanced" | "quality" | null;
};
