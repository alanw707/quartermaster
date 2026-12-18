/**
 * The session phase's shapes (session-phase.ts), apart from it, so the runner's events (events.ts) carry
 * a phase without importing the module that keeps it (scripts/check-imports.ts fails on any import cycle,
 * type-only ones included). Each is re-exported from session-phase.ts, `WorkerLabel` from events.ts too.
 */

/** Which worker a routed prompt is from (milestone ten, ticket 03): its session id and its job's number in the call. */
export type WorkerLabel = { id: string; job: number };

/** What a session is doing when nothing waits for the developer. */
export type SessionActivity = "idle" | "turn" | "drafting" | "checks";

/**
 * What a session waits for from the developer: a permission prompt (a worker's, routed to its chief, included),
 * a reached budget's question, an extension's dialog, or a workflow gate.
 */
export type AwaitedAnswer =
  | { kind: "permission"; toolCallId: string; worker?: WorkerLabel }
  | { kind: "budget"; questionId: string }
  | { kind: "dialog"; dialogId: string; by: string }
  | { kind: "gate"; workflow: string; stage: string };

/**
 * Where a session stands, owned by the runner (`Session.phase`, told as `phase_changed`): what it is doing, or
 * what it waits for and what it was doing meanwhile. `turnStartedAt` while a turn (a drafting turn included) runs.
 */
export type SessionPhase =
  | { kind: SessionActivity; turnStartedAt?: number }
  | { kind: "awaiting"; awaiting: AwaitedAnswer; during: SessionActivity; turnStartedAt?: number };

/** A question waiting for the developer, as an object with the id its answer names (`questionId` in session-phase.ts). */
export type PendingQuestion = AwaitedAnswer & { id: string };

/**
 * Reads the developer's answer to a question the session asked; undefined when input has ended or `signal`
 * aborted. `question` names the question read for (a permission prompt's tool call id, a budget question's
 * `questionId`), so a client with several pending routes the answer by id rather than by when it was read; a
 * client with one place to answer (the command line) may ignore it.
 */
export type ReadAnswer = (signal?: AbortSignal, question?: string) => Promise<string | undefined>;
