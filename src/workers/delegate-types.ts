import { type AgentProfile } from "../agents/profiles.ts";
import type { RunnerEvent } from "../events.ts";
import type { PermissionLevel } from "../permissions.ts";
import type { LoadedSettings } from "../settings.ts";
import type { TreeBudget } from "../budget-ledger.ts";
import type { CheckConfig } from "../checks/config.ts";
import type { Verdict } from "../checks/verdict.ts";
import { type WorktreeSetupRun } from "../worktree-setup.ts";
import type { RunningWorkers } from "./running.ts";
import type { SessionOptions } from "../session-options.ts";
import { type ModelSpec } from "./jobs.ts";

/** What `delegate` needs of the chief, read when a call runs. */
export type Chief = {
  sessionId: string;
  cwd: string;
  settings: LoadedSettings;
  permissionLevel: PermissionLevel;
  /** The agents found when the chief started; none for a caller that offers no agents. */
  agents?: readonly AgentProfile[];
  promptChars?: number;
  skillNames?: readonly string[];
  /** The model the chief's next request goes to: a job's default. */
  model: ModelSpec;
  /** Avoid importing the runner here. */
  newSession(options: SessionOptions): WorkerSession;
  /** Client-only, not recorded in the chief. */
  emit(event: RunnerEvent): void;
  /** The chief's client's answers: a writing worker's prompts are answered where the chief's are (ticket 03). */
  readAnswer?: import("../session-phase.ts").ReadAnswer;
  /** The chief's running workers, to list and cancel (ticket 05). */
  reserveJobs?: (count: number) => void;
  workers: RunningWorkers;
  gate?: ReturnType<typeof promptGate>;
  /** The tree's budgets (milestone twelve, ticket 03), shared with every worker; absent when none is set. */
  budget?: TreeBudget;
};

/** What `delegate` uses of a worker's session. */
export type WorkerSession = {
  readonly queue?: import("../queue.ts").MessageQueue;
  steerNow?(): void;
  turn(text: string): Promise<boolean>;
  lastReply(): string | undefined;
  interrupt(): unknown;
  end(reason: "reported" | "interrupt" | "cancelled"): void;
  stopAfterStep(reason: string): void;
  readonly checks: readonly CheckConfig[];
  verdict(): Verdict;
  runChecks(): Promise<Verdict>;
  /** Its worktree's setup (`worktrees.setup`), run before its baseline; undefined with none. */
  readonly worktreeSetup?: WorktreeSetupRun | undefined;
  readonly record: { readonly sessionId: string; append(type: string, fields: Record<string, unknown>): unknown };
};


/**
 * A queue of one: each `ask` runs once those before it have settled, and the session that asked has recorded
 * and told its decision: the next starts a macrotask later, after the asker's own continuation has run.
 */
export function promptGate(): <T>(ask: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(ask: () => Promise<T>) => {
    const run = tail.then(ask, ask);
    tail = run.catch(() => {}).then(() => new Promise((resolve) => setTimeout(resolve, 0)));
    return run;
  };
}
