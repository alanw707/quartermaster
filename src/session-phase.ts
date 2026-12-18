import type { RunnerEvent, WorkerLabel } from "./events.ts";
import type { PendingGate } from "./workflows/state.ts";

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
 * The id a question waiting for the developer is answered by: a permission prompt's tool call id, a budget
 * question's `questionId` (told on `budget_asked`), a dialog's id, a gate's `workflow/stage`.
 */
export function questionId(awaiting: AwaitedAnswer): string {
  switch (awaiting.kind) {
    case "permission":
      return awaiting.toolCallId;
    case "budget":
      return awaiting.questionId;
    case "dialog":
      return awaiting.dialogId;
    case "gate":
      return `${awaiting.workflow}/${awaiting.stage}`;
  }
}

/** A question waiting for the developer, as an object with the id its answer names (`questionId`). */
export type PendingQuestion = AwaitedAnswer & { id: string };

/**
 * Reads the developer's answer to a question the session asked; undefined when input has ended or `signal`
 * aborted. `question` names the question read for (a permission prompt's tool call id, a budget question's
 * `questionId`), so a client with several pending routes the answer by id rather than by when it was read; a
 * client with one place to answer (the command line) may ignore it.
 */
export type ReadAnswer = (signal?: AbortSignal, question?: string) => Promise<string | undefined>;

/**
 * Where a session stands, owned by the runner (`Session.phase`, told as `phase_changed`): what it is doing, or
 * what it waits for and what it was doing meanwhile. `turnStartedAt` while a turn (a drafting turn included) runs.
 */
export type SessionPhase =
  | { kind: SessionActivity; turnStartedAt?: number }
  | { kind: "awaiting"; awaiting: AwaitedAnswer; during: SessionActivity; turnStartedAt?: number };

/** The events that can move a phase; a dialog's and a gate's are read from the session's own state when they come. */
const MOVES = new Set<string>(["turn_started", "turn_ended", "checks_started", "checks_ended", "permission_asked", "permission_decided", "budget_asked", "budget_decided", "dialog_asked", "dialog_answered", "workflow_stage", "workflow_gate"]);

/**
 * The runner's phase, kept from the events it emits as it emits them (before its client hears each) and the
 * state it holds itself (its open dialogs, its pending gate). A question waits from its `_asked` to its answer:
 * the permission prompt asked last until it is decided, as the app has one place to answer.
 */
export class PhaseTracker {
  private turnStartedAt: number | undefined;
  private drafting = false;
  private checks = 0;
  private prompt: { toolCallId: string; worker?: WorkerLabel } | undefined;
  private budget: string | undefined;
  private told = JSON.stringify({ kind: "idle" });

  /** Hear an event the session emits; true when it can move the phase (`phase` is then worth asking again). */
  hear(event: RunnerEvent): boolean {
    if (!MOVES.has(event.type)) return false;
    switch (event.type) {
      case "turn_started":
        this.turnStartedAt = Date.now();
        break;
      case "turn_ended":
        this.turnStartedAt = undefined;
        break;
      case "checks_started":
        this.checks++;
        break;
      case "checks_ended":
        this.checks = Math.max(0, this.checks - 1);
        break;
      case "permission_asked":
        this.prompt = { toolCallId: event.toolCallId, ...(event.worker !== undefined ? { worker: event.worker } : {}) };
        break;
      case "permission_decided":
        if (this.prompt?.toolCallId === event.toolCallId) this.prompt = undefined;
        break;
      case "budget_asked":
        this.budget = event.questionId;
        break;
      case "budget_decided":
        this.budget = undefined;
        break;
    }
    return true;
  }

  /** A Handoff's drafting turn starts or ends. */
  draft(on: boolean): void {
    this.drafting = on;
  }

  /** The phase now; `dialog` the oldest dialog open, `gate` the gate waiting, as the session holds them. */
  phase(dialog: { dialogId: string; by: string } | undefined, gate: PendingGate | undefined): SessionPhase {
    const during: SessionActivity = this.checks > 0 ? "checks" : this.drafting ? "drafting" : this.turnStartedAt !== undefined ? "turn" : "idle";
    const started = this.turnStartedAt !== undefined ? { turnStartedAt: this.turnStartedAt } : {};
    const awaiting: AwaitedAnswer | undefined = this.prompt
      ? { kind: "permission", ...this.prompt }
      : this.budget !== undefined
        ? { kind: "budget", questionId: this.budget }
        : dialog
          ? { kind: "dialog", dialogId: dialog.dialogId, by: dialog.by }
          : gate
            ? { kind: "gate", workflow: gate.name, stage: gate.stage }
            : undefined;
    return awaiting ? { kind: "awaiting", awaiting, during, ...started } : { kind: during, ...started };
  }

  /** Whether `phase` differs from the phase last told; it is told from now on. */
  changed(phase: SessionPhase): boolean {
    const key = JSON.stringify(phase);
    if (key === this.told) return false;
    this.told = key;
    return true;
  }
}
