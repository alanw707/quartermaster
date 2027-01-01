/**
 * Which of a session's model requests may go (milestone twelve, ticket 03): the tree's budgets, checked and
 * reserved before every request and settled after it, and the request gates work outside the session puts on
 * it (a goal run's token budget, an automatic Handoff turn). Every attempt is asked, HTTP retries included.
 */
import { createAssistantMessageEventStream, type Api, type AssistantMessage, type Model } from "@mariozechner/pi-ai";
import { TreeBudget, budgetEvent } from "./budget-ledger.ts";
import { ceilingFor, budgetQuestion, budgetWords, parseBudgetAnswer, suggestedRaise, type BudgetDecision, type ScopeState } from "./budgets.ts";
import type { BudgetReached, RunnerEvent } from "./events.ts";
import type { UsageMeter } from "./cost.ts";
import type { Connection } from "./gateway.ts";
import type { SessionEvent, SessionRecord } from "./record.ts";
import type { Settings } from "./settings.ts";
import type { ReadAnswer } from "./session-phase.ts";

/** Budget questions asked in this process, so each has its own id. */
let budgetQuestions = 0;

/** Work that limits a session's model requests from outside it, such as a goal
 * run's token budget. Installed with `addRequestGate`; every part is optional. */
export type RequestGate = {
  /** Asked before each model attempt, HTTP retries included. False refuses it. */
  permit?: () => boolean;
  /** Told the tokens of each completed response, cache reads and writes included. */
  charge?: (tokens: number) => void;
  /** Told every event the session emits, before its listeners. */
  activity?: (event: RunnerEvent) => void;
};

/** What the admission uses of its session. */
export type AdmissionContext = {
  record: SessionRecord;
  emit(event: RunnerEvent): void;
  meter: UsageMeter;
  /** The connection the next request goes to: it changes at a switch or a fallback (ADR-0026). */
  connection(): Connection;
  /** The running turn's signal; undefined between turns. */
  turnSignal(): AbortSignal | undefined;
  /** A worker's: latched by its chief across worker setup, baseline and generation. */
  workerCancelled?: () => boolean;
  /** Reads the developer's answer to a reached budget's question; without it, a reached budget stops. */
  readAnswer?: ReadAnswer;
};

export class RequestAdmission {
  /** The tree's budgets (milestone twelve, ticket 03): checked before every request; undefined when none is set. */
  budget: TreeBudget | undefined;
  /** Request gates in force (an explicit desktop run, an automatic Handoff turn), shared with workers. */
  readonly gates = new Set<RequestGate>();
  /** The `budget_reserved` of the request in flight, until it is settled. */
  private reservation: number | undefined;
  /** Whether the current attempt's request was written, so a retry of it is a new request to admit. */
  private attemptSent = false;
  /** Whether a retry was refused by a budget: the turn stops there. */
  retryStopped = false;
  /** Whether this session started the tree's budgets, and so asks the developer when one is reached. */
  ownsBudget = false;

  constructor(private readonly ctx: AdmissionContext) {}

  /**
   * Join the tree's budgets (milestone twelve, ticket 03): a worker its chief's (`shared`), any other session its own when
   * a budget is set. The budgets read the session's turns (a continued session's earlier ones too) and the
   * running turn's figures so far, so a long turn is counted before it ends.
   */
  join(earlier: readonly SessionEvent[] | undefined, shared: TreeBudget | undefined, budgets: Settings["budgets"], successor = false): void {
    const { record, meter } = this.ctx;
    this.budget = shared ?? TreeBudget.for(record.sessionId, budgets);
    if (!this.budget) return;
    const own = (earlier ?? []).filter(budgetEvent);
    record.watch((event) => {
      if (event.type === "request") {
        this.attemptSent = true;
        this.budget?.dispatched(record.sessionId);
      }
      if (budgetEvent(event)) own.push(event);
      if (event.type === "request_failed" && (event.sent === false || [400, 401, 403, 404, 413, 429].includes(Number(event.status)))) {
        this.finishReservation(true);
      }
    });
    this.budget.join(record.sessionId, () => {
      const running = meter.provisional();
      return running ? [...own, { seq: -1, time: new Date().toISOString(), type: "turn_usage", ...running } as SessionEvent] : own;
    });
    if (!shared || successor) {
      this.ownsBudget = true;
      this.budget.asker = (state, sessionId, signal) => this.askBudget(state, sessionId, signal);
    }
  }

  /** A turn starts: no retry of it has been refused yet. */
  startTurn(): void {
    this.retryStopped = false;
  }

  /** The loop's first attempt at a request: true to send it. Refused when a retry was refused, or a budget stops it. */
  async admitRequest(signal: AbortSignal): Promise<boolean> {
    this.attemptSent = false;
    return !this.retryStopped && (await this.budgetAllows(signal));
  }

  /**
   * Before every request (milestone twelve, ticket 03): true to send it. A reached budget is recorded as
   * `budget_reached` and waits on the developer's answer, which the tree's chief asks for.
   */
  private async budgetAllows(signal?: AbortSignal): Promise<boolean> {
    if (!this.budget) return true;
    const { record, meter } = this.ctx;
    const connection = this.ctx.connection();
    const model = connection.model;
    // A smaller display window does not constrain the provider. Ignore
    // guessed fallback limits. Where no output cap is guaranteed, reserve
    // the entire window for output independently of the input allowance.
    const window = Math.max(0, ...connection.contextWindows.map(option => option.tokens));
    const output = connection.provider === "anthropic" ? model.maxTokens : Math.max(window, model.maxTokens);
    const maximum = ceilingFor(window, output, meter.appliedPrice);
    return this.budget.check(
      record.sessionId,
      (state) => {
        const reached = reachedFields(state, record.sessionId);
        record.append("budget_reached", reached);
        this.ctx.emit({ type: "budget_reached", text: budgetWords(state), ...reached });
      },
      signal, maximum, () => {
        this.reservation = record.append("budget_reserved", { provider: connection.provider, model: model.id, maximum }).seq;
      },
    );
  }

  /** Retain the ceiling on ambiguous failures and local estimates. A confirmed
   * rejection releases it. A metered reply replaces it with cumulative usage
   * so other processes see the turn even while its tools are running. */
  finishReservation(release: boolean): void {
    const reservation = this.reservation;
    if (reservation === undefined) return;
    this.reservation = undefined;
    const usage = this.ctx.meter.provisional();
    this.ctx.record.append("budget_settled", { reservation, release, ...(usage ? { usage } : {}) });
  }

  /** A reply was recorded: its reservation settled, released when nothing was sent or what it cost was measured. */
  replyRecorded(message: AssistantMessage): void {
    if (this.reservation === undefined) return;
    const measured = message.usage?.totalTokens > 0 && !this.ctx.meter.provisional()?.countedLocally;
    this.finishReservation(!this.attemptSent || measured);
  }

  /** The stream already reserved its first attempt. HTTP retries, including
   * those after credential renewal, must independently pass the same gate. */
  async beforeAttempt(): Promise<boolean> {
    if (this.ctx.workerCancelled?.()) return false;
    if (!this.budget) return this.gatesPermit();
    if (this.retryStopped || this.ctx.turnSignal()?.aborted) return false;
    if (!this.attemptSent) return this.gatesPermit();
    this.finishReservation(false);
    if (!await this.budgetAllows(this.ctx.turnSignal())) {
      this.retryStopped = true;
      return false;
    }
    return this.gatesPermit();
  }

  /** Put a gate on the session's requests until the returned function is called (`Session.addRequestGate`). */
  addGate(gate: RequestGate): () => void {
    this.gates.add(gate);
    return () => void this.gates.delete(gate);
  }

  private gatesPermit(): boolean {
    for (const gate of this.gates) if (gate.permit && !gate.permit()) return false;
    return true;
  }

  /** Every gate is told each event the session emits, before its listeners. */
  activity(event: RunnerEvent): void {
    for (const gate of this.gates) gate.activity?.(event);
  }

  /** Every gate is told the tokens of a completed response. */
  charge(tokens: number): void {
    for (const gate of this.gates) gate.charge?.(tokens);
  }

  /**
   * The chief's question about a reached budget (any session of its tree may have reached it): asked as a
   * permission prompt is, through `readAnswer`; no answer (no client, input ended, an interrupt) stops.
   * The decision is recorded in this record as `budget_decided`, where the tree's raises are read from.
   */
  private async askBudget(state: ScopeState, sessionId: string, signal?: AbortSignal): Promise<BudgetDecision> {
    const reached = reachedFields(state, sessionId);
    const questionId = `budget-${++budgetQuestions}-${sessionId}`;
    this.ctx.emit({ type: "budget_asked", questionId, text: budgetQuestion(state), suggested: suggestedRaise(state), ...reached });
    const read = this.ctx.readAnswer;
    const answer = read ? await read(signal, questionId) : undefined;
    // A hard ceiling can be raised only by entering an explicit amount.
    const parsed = parseBudgetAnswer(answer === "" && !state.budget.hard ? String(suggestedRaise(state)) : answer);
    const decision: BudgetDecision = parsed.decision === "raise" && (!Number.isFinite(state.limit + parsed.by) ||
      ((state.budget.unit === "requests" || state.budget.unit === "tokens") && !Number.isSafeInteger(parsed.by)))
      ? { decision: "stop" } : parsed;
    const decided = {
      scope: state.scope,
      session: sessionId,
      unit: state.budget.unit,
      notional: state.budget.notional ?? false,
      decision: decision.decision,
      ...(decision.decision === "raise" ? { by: decision.by } : {}),
      limit: state.limit + (decision.decision === "raise" ? decision.by : 0),
    };
    this.ctx.record.append("budget_decided", decided);
    this.ctx.emit({ type: "budget_decided", ...decided });
    return decision;
  }
}

/** A reached budget as `budget_reached` and the question record and tell it (milestone twelve, ticket 03). */
function reachedFields(state: ScopeState, session: string): BudgetReached {
  return {
    scope: state.scope,
    session,
    unit: state.budget.unit,
    ...(state.budget.notional ? { notional: true as const } : {}),
    limit: state.limit,
    spent: state.spent,
    unknown: state.unknown,
    apart: state.apart,
    ...(state.budget.hard ? { hard: true as const } : {}),
    ...(state.blocked ? { blocked: state.blocked } : {}),
    ...(state.next !== undefined ? { next: state.next } : {}),
    ...(state.reserved !== undefined ? { reserved: state.reserved } : {}),
  };
}

/** The reply to a request a budget's stop kept from being sent: no content, aborted, so the loop ends the turn and nothing is counted. */
export function notSentForBudget(model: Model<Api>) {
  const stream = createAssistantMessageEventStream();
  const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const message: AssistantMessage = {
    role: "assistant",
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: { ...zero, totalTokens: 0, cost: { ...zero, total: 0 } },
    stopReason: "aborted",
    errorMessage: "stopped at the budget",
    timestamp: Date.now(),
  };
  stream.push({ type: "error", reason: "aborted", error: message });
  stream.end(message);
  return stream;
}
