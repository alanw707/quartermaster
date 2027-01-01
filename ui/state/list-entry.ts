import type { WorkerFacts } from "../../src/workers/list-facts.ts";

/** One session as the core lists it (`ServedListEntry`). `live` is set while this core runs it. */
export type ListEntry = WorkerFacts & {
  lead?: true;
  external?: true;
  endedAt?: string;
  id: string;
  started?: string;
  provider?: string;
  model?: string;
  cwd?: string;
  /** The first line of the developer's first message; absent before one is sent. */
  title?: string;
  /** The developer's latest message when it differs from the title, and when it was sent. */
  latest?: string;
  askedAt?: string;
  /** When the latest turn was recorded. */
  workedAt?: string;
  turns: number;
  /** Interrupted and held by no process: Continue recovers it (the core's `SessionListEntry.recoverable`). */
  recoverable?: true;
  status: "ended" | "interrupted" | "running";
  statusText: string;
  endReason?: string;
  costText: string;
  from?: string;
  autoFrom?: string;
  continued?: number;
  handoffNotStarted?: boolean;
  /** A Worker's chief, `delegate` call and job (milestone ten, ticket 07); absent for any other session. */
  brief?: { chief: string; toolCallId: string; job: number };
  /** `writing`: its current turn (or its last, until the next starts) changed files (milestone eight, ticket 08). */
  live?: { status: "running" | "waiting"; busy: boolean; background?: number; waitingFor?: { kind: "permission" } | { kind: "budget" } | { kind: "dialog"; by: string } | { kind: "gate"; workflow: string; stage: string }; writing?: true };
};
