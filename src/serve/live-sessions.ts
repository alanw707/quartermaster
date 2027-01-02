import { checkActivity, type CheckActivity } from "../checks/activity.ts";
import { basename } from "node:path";
import type { Coordinate } from "../coordinate.ts";
import { LiveExchange } from "./live-exchange.ts";
import type { EndReason, RunnerEvent, RunnerEventListener, WorkerLabel } from "../events.ts";
import type { CancelOutcome, RunningWorker } from "../workers/running.ts";
import type { ChatImage } from "../chat-image.ts";
import type { Skill } from "../skills.ts";
import { HANDOFF_REQUESTED } from "../exchange.ts";
import type { Connection, ProviderName } from "../gateway.ts";
import { describeAutoContinueStop, describeTrigger, type HandoffTrigger } from "../handoff-settings.ts";
import {
  buildHandoffByRules,
  prepareLiveLeadHandoff,
  requestHandoff,
  startFromHandoff,
  type Handoff,
  type StartFromHandoff,
} from "../handoff.ts";
import type { PermissionLevel } from "../permissions.ts";
import type { Verdict } from "../checks/verdict.ts";
import type { VerdictView } from "../checks/view.ts";
import type { PreviousContent } from "../tools/previous.ts";
import { proposePrefix } from "../permission-rules.ts";
import { WorkflowError, SwitchRefused, Session, type AutoContinue as AutoContinueDecision, type ModelChoice } from "../runner.ts";
import type { ThinkingSetting } from "../settings.ts";
import type { ModelsSettings, SwitchReason } from "../model-roles.ts";
import { continueSession } from "../continue.ts";
import { useFolder } from "../recent-folders.ts";
import { MessageQueue, type QueuedMessage, type QueueKind } from "../queue.ts";
import { loadExtensions, type SessionExtensions } from "../extensions.ts";
import { PlanRun, bindHandoffGoal, boundHandoffTurn, hasGoalBudget } from "../plan-run.ts";
import { canQueueResume, type Plan, type Progress } from "../studio.ts";
import { findTemplate, type PlanPick } from "../plan-draft.ts";
import { library } from "./studio.ts";
import { newSessionId, type SessionEvent } from "../record.ts";
import type { SessionWorktree } from "../workspace.ts";
import type { AskedDialog, DialogAnswer } from "../dialogs.ts";
import { loadSettings, type LoadedSettings } from "../settings.ts";
import type { PendingGate } from "../workflows/state.ts";
import type { PendingQuestion, ReadAnswer, SessionPhase } from "../session-phase.ts";

/**
 * The sessions `qm serve` is running. Each live session wraps one runner
 * `Session` (with its own `Connection`, so its record holds only its own
 * requests) and broadcasts the runner's events to every open stream.
 *
 * A stream hears events from the moment it subscribes; nothing is replayed
 * (the exchange so far is in the record). After the session ends, a
 * `session_ended` event is sent and every stream is closed.
 *
 * Handoffs (ticket 07) go through the core operations `qm run` calls
 * (`src/handoff.ts`): a live session drafts one on request or when the
 * automatic trigger is due after a turn, and a live session can be started
 * from any session's Handoff.
 */

/** A Handoff as the API gives it: the Handoff, and the session started from it, if any. */
export type HandoffView = Handoff & { startedSessionId: string | null };

/** What a live session says about its Handoff on its stream. */
export type HandoffEvent =
  | { type: "handoff_returned"; queue: QueuedMessage[] }
  /** A drafting turn starts, its message written by Quartermaster; `trigger` says why when the automatic trigger asked. */
  | { type: "handoff_drafting"; automatic?: true; label: string; text: string; trigger?: string }
  /** No Handoff came of the drafting turn; the session is still open. After `failed` or `no_text` a choice waits (`pendingHandoff`). */
  | { type: "handoff_not_drafted"; reason: "failed"; error: string }
  | { type: "handoff_not_drafted"; reason: "no_text" | "interrupted" }
  /**
   * The Handoff is recorded; `session_ended` `"handoff"` follows. `contextLimit` when the drafting request
   * failed at the context limit and the Handoff was built by fixed rules in its place. `startedSessionId`
   * is null here; `handoff_started` follows when auto-continue starts a session from it.
   */
  | { type: "handoff_ready"; handoff: HandoffView; contextLimit?: true }
  /** Auto-continue started a session from the Handoff at once (ticket 06), before `session_ended`. */
  | { type: "handoff_started"; startedSessionId: string; auto: true }
  /** Auto-continue is on but reached `handoff.autoContinueLimit`: the Handoff waits for the developer. `text` is what `qm run` says. */
  | { type: "auto_continue_stopped"; limit: number; text: string };

/** What a live session's stream carries: the runner's events, its Handoff, and the end of the session. */
export type StreamEvent = { type: "commands_changed"; commands: import("./slash-command.ts").SlashCommand[] } | { type: "desktop_progress"; progress: Progress; busy?: boolean } | RunnerEvent | HandoffEvent | { type: "verdict_changed" } | { type: "session_ended"; reason: EndReason };

export type StreamListener = (event: StreamEvent) => void;

/**
 * Everything `LiveSessions.start` needs: the settings for `cwd` and its
 * extensions, loaded (asynchronously) before the session is made. Throws a
 * `ConfigError` (an `ExtensionError` is one) naming the file that stops the start.
 * `made`: the session's id when it was chosen beforehand, and the worktree
 * made for it to work in (ticket 07), `cwd` being in it.
 */
export async function startOptions(
  connection: Connection,
  cwd: string,
  permissionLevel: PermissionLevel,
  thinking?: ThinkingSetting,
  made: { sessionId?: string; worktree?: SessionWorktree } = {},
): Promise<StartOptions> {
  const settings = loadSettings(cwd);
  const extensions = await loadExtensions({ cwd, settings, model: connection.model.id, sessionId: made.sessionId ?? newSessionId() });
  return { connection, cwd, permissionLevel, settings, extensions, ...(thinking ? { thinking } : {}), ...(made.worktree ? { worktree: made.worktree } : {}) };
}

export type StartOptions = {
  connection: Connection;
  cwd: string;
  permissionLevel: PermissionLevel;
  /** The settings for `cwd`, read once, and the extensions loaded with them (`startOptions`). */
  settings: LoadedSettings;
  extensions: SessionExtensions;
  /** A thinking level chosen at start, in place of the settings' (ADR-0018). */
  thinking?: ThinkingSetting;
  /** The worktree made for the session (ticket 07), recorded in its `session_start`. */
  worktree?: SessionWorktree;
};

/** What a start from a Handoff is given; each setting left out is the old session's. */
export type HandoffChoices = Omit<StartFromHandoff, "onEvent" | "readAnswer">;

/**
 * Whether an automatic Handoff starts its new session at once. Called once
 * the Handoff is recorded, when the session's `autoContinueDecision` (ticket
 * 06, read before drafting) is not `limit`; returns the choices to start with
 * (`{}` for the old session's settings) or undefined to wait for the
 * developer, as `qm run` waits. `qm serve` uses `followDecision`; tests may
 * pass their own.
 */
export type AutoContinue = (handoff: Handoff, trigger: HandoffTrigger, decision: AutoContinueDecision) => HandoffChoices | undefined;

/** `qm serve`'s auto-continue, as `qm run`'s: start when the session's decision says so, carrying the count. */
export const followDecision: AutoContinue = (_handoff, _trigger, decision) =>
  decision.do === "start" ? { autoContinueCount: decision.count } : undefined;

/** A message sent to a session that has ended. The API answers 409. */
export class SessionEnded extends Error {}

/** A message sent while a turn runs. The API answers 409. */
export class TurnRunning extends Error {}

/** An answer to a permission prompt already decided. The API answers 409. */
export class PromptAlreadyDecided extends Error {}

/** A refusal that the API answers with 404: no such permission prompt was ever asked. */
export class UnknownPrompt extends Error {}

/** A Handoff built by fixed rules when no drafting failure waits for that choice. The API answers 409. */
export class NoDraftingFailure extends Error {}

/** An answer to a permission prompt from the app. */
export type PermissionAnswer = "allow" | "deny" | "always";

/** A permission prompt waiting for the developer's answer; `inner`: for a `use_tool` call, the tool it calls, which is what is asked about (ticket 02). */
export type PendingPrompt = { toolCallId: string; name: string; inner?: string; description: string; arguments?: unknown; previous?: PreviousContent; proposal?: string; worker?: WorkerLabel };

/**
 * A reached budget waiting for the developer's answer (milestone twelve, ticket 03): the question, the
 * budget, and the raise suggested. Asked on the tree's chief, for every session of the tree.
 */
export type PendingBudget = Omit<Extract<RunnerEvent, { type: "budget_asked" }>, "type">;

/** An answer to a budget question already answered, or none asked. The API answers 409. */
export class NoBudgetQuestion extends Error {}

/** A Handoff on its way in a running session: being drafted, or failed and waiting for the developer's choice. */
export type PendingHandoff = { state: "drafting"; automatic?: true } | { state: "failed"; reason: "failed"; error: string } | { state: "failed"; reason: "no_text" };

/** Background commands count as activity but do not prevent a new turn. */
export type LiveStatus = { status: "running" | "waiting"; busy: boolean; background?: number; waitingFor?: WaitingFor; writing?: true };

export type WaitingFor = { kind: "permission" } | { kind: "budget" } | { kind: "dialog"; by: string } | { kind: "gate"; workflow: string; stage: string };

/** What the session list says a session waits for, read from the runner's phase (`Session.phase`). */
export function waitingFor(phase: SessionPhase): WaitingFor | undefined {
  if (phase.kind !== "awaiting") return undefined;
  const { awaiting } = phase;
  switch (awaiting.kind) {
    case "permission":
      return { kind: "permission" };
    case "budget":
      return { kind: "budget" };
    case "dialog":
      return { kind: "dialog", by: awaiting.by };
    case "gate":
      return { kind: "gate", workflow: awaiting.workflow, stage: awaiting.stage };
  }
}

/** Where a running session stands: its phase, as the runner owns it, and `busy` from its turn and its running workers. */
export function liveStatus(live: Pick<LiveSession, "phase" | "busy" | "writing" | "background">): LiveStatus {
  const waiting = waitingFor(live.phase);
  const status: LiveStatus = { status: waiting ? "waiting" : "running", busy: live.busy };
  if (waiting) status.waitingFor = waiting;
  if (live.writing) status.writing = true;
  if (live.background) status.background = live.background;
  return status;
}

/** A change to the set of running sessions or to where one stands (`LiveSessions.watch`). */
export type LiveChange =
  | { type: "started"; live: LiveSession }
  | ({ type: "status"; live: LiveSession } & LiveStatus)
  /** The session switched model, thinking level or context window (ADR-0018): its list entry changes. */
  | { type: "model"; live: LiveSession }
  | { type: "ended"; live: LiveSession; reason: EndReason };

export type LiveChangeListener = (change: LiveChange) => void;

/** A worker started by a running chief's `delegate`, or ended (`LiveSessions.watchWorkers`, milestone ten, ticket 07). */
export type WorkerChange = { type: "started" | "ended" | "reviewed"; chief: string; id: string; record: string };

export type WorkerChangeListener = (change: WorkerChange) => void;

/** How the runner reaches its live session. */
function desktopReader(hooks: Hooks) {
  return process.platform === "win32" && process.env.QM_APP_PID === String(process.ppid)
    ? { readDesktopAnswer: hooks.readAnswer } : {};
}

type Hooks = {
  coordinate: Coordinate;
  onEvent: RunnerEventListener;
  readAnswer: ReadAnswer;
  /** A turn an extension starts (ticket 03): run as the session's turn, so it is busy meanwhile. */
  startTurn: (run: () => Promise<boolean>) => void;
  /** A worker the session's `delegate` started (milestone ten, ticket 07). */
  onWorker: (worker: { sessionId: string; record: string }) => void;
};

/**
 * The hooks for a runner session the core makes itself (`startFromHandoff`, `continueSession`), before the live
 * session that hears it exists. Events and workers told before `attach` are kept and told, in order, at
 * `release`; a read of an answer (a permission prompt asked in that moment) and an extension's turn wait for
 * `release` too, rather than being denied or lost.
 */
function relayHooks() {
  let relay: Hooks | undefined;
  let released = false;
  const early: (() => void)[] = [];
  const relayed = Promise.withResolvers<void>();
  const later = (tell: (hooks: Hooks) => void) => {
    if (released) tell(relay!);
    else early.push(() => tell(relay!));
  };
  const hooks: Hooks = {
    coordinate: async (request, signal) => {
      await relayed.promise;
      return relay!.coordinate(request, signal);
    },
    onEvent: (event) => later((to) => to.onEvent(event)),
    onWorker: (worker) => later((to) => to.onWorker(worker)),
    startTurn: (run) => void relayed.promise.then(() => relay!.startTurn(run)),
    readAnswer: async (signal, question) => {
      await relayed.promise;
      return relay!.readAnswer(signal, question);
    },
  };
  return {
    hooks,
    /** The live session's own hooks, given as it is made; what was told so far waits for `release`. */
    attach(to: Hooks) {
      relay = to;
    },
    /** Tell what was kept, then relay everything as it comes. */
    release() {
      while (early.length) early.shift()!();
      released = true;
      relayed.resolve();
    },
  };
}

/** A runner session made for a live session, its settings, and its first turn when it starts with one running. */
function completedReply(event?: SessionEvent): string {
  const message = event?.message as { content?: {type:string; text?:string}[]; stopReason?:string } | undefined;
  if (event?.type !== "assistant_message" || message?.stopReason !== "stop" || !Array.isArray(message.content)) return "";
  const text = message.content.filter(p => p.type === "text").map(p => p.text).join("\n");
  return text.length <= 4000 ? text : text.slice(0, 3000) + "\n[Middle omitted from report]\n" + text.slice(-1000);
}

type Made = { lastReply?: string; session: Session; provider: ProviderName; model: string; cwd: string; permissionLevel: PermissionLevel; firstTurn?: Promise<unknown>; boundedGoal?: Progress };

export class LiveSession {
  /**
   * Each `delegate` call's workers as they start and end, for the Combined view's pending call: terminal outcomes
   * are kept for reconnects until the call's result is recorded, which supersedes them and prunes its group.
   */
  readonly workerProgress = new Map<string, Map<number, Extract<RunnerEvent, { type: "worker_started" | "worker_ended" }>>>();
  readonly id: string;
  readonly record: string;
  /** Snapshot for stream_opened. */
  readonly exchange: LiveExchange;
  readonly cwd: string;
  readonly permissionLevel: PermissionLevel;
  /** When the running turn started (a drafting turn included), from the runner's phase; undefined between turns. */
  get turnStartedAt(): number | undefined {
    return this.session.phase.turnStartedAt;
  }
  /** Where the session stands (`Session.phase`): what it does, or what it waits for from the developer. */
  get phase(): SessionPhase {
    return this.session.phase;
  }
  private readonly session: Session;
  get chatOnly() { return this.session.chatOnly; }
  get budgets() {
    return this.session.settings.settings.budgets;
  }
  activeChecks?: CheckActivity;
  readonly studio: PlanRun;
  startPlan(plan: Plan, target?: Progress["target"]) {
    this.refuseUnlessIdle();
    this.trackPlan(this.studio.start(plan, target));
  }
  /** Keep the Handoff bound to the paused goal. */
  private trackPlan(work: Promise<void>) {
    this.track(work.then(async () => {
      const goal = this.studio.handoffGoal;
      if (!this.ended && goal) await this.draft(this.session.handoffDue, goal);
    }));
  }
  private unsafeToResume = false;
  private toldWaiting = "null";
  get runProgress(): Progress | undefined {
    return this.studio.progress;
  }
  private announceResume() {
    const progress = this.runProgress;
    if (progress) this.broadcast({ type: "desktop_progress", progress, busy: !!this.running });
  }
  controlPlan(action: "resume" | "pause" | "stop" | "cancelResume", id: string, limits?: unknown) {
    const run = this.studio.state;
    if (!run || run.id !== id) throw new Error("This run has changed. Refresh the session.");
    if (action === "resume" && run.target && (this.busy || this.background)) throw new TurnRunning("Wait for the target session to be idle.");
    if (action === "cancelResume") {
      if (!this.studio.cancelQueuedResume(id)) throw new TurnRunning("Resume is no longer queued. Check goal progress.");
      this.announceResume();
      return;
    }
    if (action === "resume" && this.running && !this.ended && canQueueResume(run)) {
      if (this.studio.queueResume(id, limits)) this.announceResume();
      return;
    }
    if (action === "resume" || run.status !== "running") this.refuseUnlessIdle();
    const work = this.studio.control(action, limits);
    if (work) this.trackPlan(work);
  }
  private readonly listeners = new Set<StreamListener>();
  /** The running turn (and any Handoff drafted after it); undefined between turns. */
  private running: Promise<void> | undefined;
  private ended: EndReason | undefined;
  private ending: Promise<void> | undefined;
  /** Whether `session_ended` has been sent and the streams closed. */
  private closed = false;
  /** The prompt waiting for an answer, and how to give it once the runner reads it. */
  private prompt: (PendingPrompt & { arguments: unknown; give?: (answer: string | undefined) => void }) | undefined;
  /** Every prompt asked in this session, by tool call id, so an answer to one already decided is told so. */
  private readonly asked = new Set<string>();
  /** A reached budget's question waiting for an answer (milestone twelve, ticket 03), and how to give it. */
  private budgetAsk: (PendingBudget & { give?: (answer: string | undefined) => void }) | undefined;
  private handoff: PendingHandoff | undefined;
  // User input during automatic compaction must never enter the summarizer.
  private readonly carrying = new MessageQueue(items => this.broadcast({ type: "queue_changed", items }));
  /** Whether the current turn (or the last, until the next starts) has recorded a `file_changed` event. */
  private wrote = false;

  /** The provider the next request goes to: the one it started on, or switched to (ADR-0018). */
  get provider(): ProviderName {
    return this.session.runsOn.provider;
  }

  /** The model the next request goes to. */
  get model(): string {
    return this.session.runsOn.model;
  }

  /** The session's model settings (milestone twelve): its roles, pin and fallbacks, as read at its start. */
  get models(): ModelsSettings {
    return this.session.settings.settings.models;
  }

  /** The model, thinking level and context limit in effect, and what the model offers to switch to (ADR-0018). */
  async chooseAutomatic(draft: string, objective?: NonNullable<ModelChoice["auto"]>): Promise<void> {
    this.refuseUnlessIdle();
    await this.session.chooseAutomatic(draft, objective);
    this.refuseUnlessIdle();
    this.owner.modelChanged(this);
  }

  get modelChoice(): ModelChoice {
    return this.session.modelChoice;
  }

  /**
   * Switch the model, thinking level or context window from the next message on (ADR-0018):
   * recorded as `model_changed`, told on the stream, and the session list told. Refused with
   * `TurnRunning` while a turn runs and `SessionEnded` once it has ended; the runner's
   * `SwitchRefused` for a thinking level or context window the model does not offer.
   */
  switchModel(connection: Connection, choice: { thinking?: ThinkingSetting; contextTokens?: number }, reason?: SwitchReason): ModelChoice {
    this.refuseUnlessIdle();
    const chosen = this.session.switchModel(connection, choice, reason);
    this.owner.modelChanged(this);
    return chosen;
  }

  constructor(make: (hooks: Hooks) => Made, private readonly owner: Pick<LiveSessions, "forget" | "continueFrom" | "changed" | "modelChanged"> & Partial<Pick<LiveSessions, "workerStarted" | "workersReported" | "list">>) {
    const made = make({
      onEvent: (event) => {
        // The runner's phase moved: the session list is told when what the session waits for changed (busy and
        // writing are told by `track`); the stream is not, as the app reads the events themselves.
        if (event.type === "phase_changed") {
          const waiting = JSON.stringify(waitingFor(event.phase) ?? null);
          if (waiting !== this.toldWaiting) {
            this.toldWaiting = waiting;
            this.owner.changed(this);
          }
          return;
        }
        if (event.type === "failure" || event.type === "interrupted" || event.type === "budget_stopped") this.unsafeToResume = true;
        this.activeChecks = checkActivity(this.activeChecks, event);
        // A new turn clears the pencil (ticket 08). A turn the developer starts may tell `turn_started` before
        // `track` marks the session busy; `track` clears it too and tells both at once, so it is told here only mid-run
        // (a drafting or auto-continued turn after the one tracked).
        if (event.type === "turn_started" && this.wrote) {
          this.wrote = false;
          if (this.busy) this.owner.changed(this);
        }
        if (event.type === "permission_asked") {
          this.asked.add(event.toolCallId);
          this.prompt = {
            toolCallId: event.toolCallId,
            name: event.name,
            ...(event.inner !== undefined ? { inner: event.inner } : {}),
            description: event.description,
            arguments: event.arguments,
            ...(event.previous !== undefined ? { previous: event.previous } : {}),
            ...(event.proposal !== undefined ? { proposal: event.proposal } : {}),
            // A worker's prompt, routed here (milestone ten, ticket 03): answered as the chief's own are, labelled.
            ...(event.worker !== undefined ? { worker: event.worker } : {}),
          };
        }
        if (event.type === "permission_decided" && this.prompt?.toolCallId === event.toolCallId) this.prompt = undefined;
        // A budget's question (milestone twelve, ticket 03): the runner reads its answer right after asking.
        if (event.type === "budget_asked") {
          const { type: _type, ...asked } = event;
          this.budgetAsk = asked;
        }
        if (event.type === "budget_decided") this.budgetAsk = undefined;
        if (event.type === "background_jobs") {
          const count = event.jobs.filter(job => job.endedAt === undefined).length;
          if (count !== this.background) {
            this.background = count;
            this.owner.changed(this);
          }
        }
        if (event.type === "worker_started" || event.type === "worker_ended") {
          let group = this.workerProgress.get(event.toolCallId);
          if (!group) this.workerProgress.set(event.toolCallId, group = new Map());
          group.set(event.job, event);
          this.owner.changed(this);
        }
        if (event.type === "worker_ended") this.owner.workersReported?.(this.id, event.workerId);
        this.broadcast(event);
      },
      readAnswer: (signal, question) => this.readAnswer(signal, question),
      // Later than now: the session may start one while it is being made, before this live session is registered.
      startTurn: (run) => queueMicrotask(() => this.extensionTurn(run)),
      coordinate: (request, signal) => this.coordinate(request, signal),
      onWorker: (worker) => this.owner.workerStarted?.(this.id, worker),
    });
    this.session = made.session;
    this.latestReport = made.lastReply ?? "";
    this.cwd = made.cwd;
    this.permissionLevel = made.permissionLevel;
    this.id = this.session.record.sessionId;
    this.record = this.session.record.path;
    this.exchange = new LiveExchange(this.record, (listener) => this.session.record.watch(listener));
    this.studio = new PlanRun(this.session, {
      update: (progress) => this.broadcast({ type: "desktop_progress", progress }),
      workersEnded: () => this.owner.workersReported?.(this.id),
      switched: () => this.owner.modelChanged(this),
    });
    // A `delegate` call's result recorded supersedes its workers' progress (combined-api reads the record from then on).
    this.session.record.watch((event) => {
      if (event.type === "user_message") this.latestReport = "";
      if (event.type === "assistant_message") this.latestReport = completedReply(event);
      if (event.type !== "tool_result" && event.type !== "desktop_workers") return;
      const message = event.message as { toolName?: string; toolCallId?: string; details?: { pending?: unknown; groupSize?: number; workers?: { job: number }[] } } | undefined;
      if (message?.toolName === "delegate" && !message.details?.pending && message.toolCallId) {
        const group = this.workerProgress.get(message.toolCallId);
        if (message.details?.groupSize && group) {
          for (const worker of message.details.workers ?? []) group.delete(worker.job);
          if (group.size) return;
        }
        this.workerProgress.delete(message.toolCallId);
      }
    });
    // A recorded change or check result changes the verdict: the app is told rather than asking after every result.
    this.session.record.watch((event) => {
      if (["file_changed", "restored", "check_run", "head_moved"].includes(event.type)) this.verdictChanged();
    });
    // A file the session changed this turn marks it in the session list (ticket 08), told as the change is recorded.
    this.session.record.watch((event) => {
      if (event.type !== "file_changed" || this.wrote) return;
      this.wrote = true;
      this.owner.changed(this);
    });
    // Warnings about the prompt files and skills (skipped, or shadowed by a built-in command) are said once, at start, as `qm run` says them.
    for (const notice of [...(this.session.prompts?.notices ?? []), ...this.session.skillNotices]) console.error(`qm serve: session ${this.id}: ${notice}`);
    if (made.firstTurn) this.track(made.firstTurn.then(() => {
      if (!made.boundedGoal) return this.afterTurn();
      if (this.studio.state) this.broadcast({ type: "desktop_progress", progress: this.runProgress!, busy: false });
      const due = this.session.handoffDue;
      if (due && !this.ended && !this.unsafeToResume && hasGoalBudget(made.boundedGoal)) return this.draft(due, made.boundedGoal);
    }));
    else if (this.studio.stageWaiting) this.track(this.afterTurn());
  }

  get lead() { return this.session.bot?.name === "quartermaster"; }
  private latestReport = "";
  private static nextNumber = 1;
  private readonly number = LiveSession.nextNumber++;
  private get transferLabel() {
    return this.cwd + " · Session " + this.number + " · " + this.model + " · " + this.permissionLevel;
  }

  /** A transfer always needs its own decision, including in automatic mode. */
  private coordinate: Coordinate = async ({ action, target, message, steer }, signal) => {
    const peers = () => (this.owner.list?.() ?? []).filter(peer => peer !== this && !peer.ended && !peer.transferred && !peer.transferring);
    if (!this.lead || this.ended || this.transferred || signal?.aborted) return "Unavailable.";
    if (action === "list") return JSON.stringify(peers().map(peer => ({
      target: peer.id, session: peer.number, ...(peer.lead ? { role: "Quartermaster", workers: peer.session.workers.list().length } : {}), project: basename(peer.cwd), model: peer.model, status: waitingFor(peer.phase) ? "waiting" : peer.busy ? "busy" : "idle",
    })));
    const peer = peers().find(other => other.id === target);
    if (!peer) return "That session is no longer available. List active sessions again.";
    const sending = action === "send";
    if (sending && !message?.trim()) return "Provide the instruction.";
    const text = sending ? message!.trim() : peer.latestReport;
    if (!text) return "No completed reply available yet.";
    const dialogs = this.extensions.dialogs;
    const busy = peer.busy;
    const steering = busy && steer === true;
    const title = sending ? (steering ? "Steer " : busy ? "Queue for " : "Send to ") + basename(peer.cwd) + "?" : "Share this reply with Quartermaster?";
    const name = peer.transferLabel;
    const decision = dialogs.confirmTransfer(title, name + "\n\n" + text);
    const pending = dialogs.pending.at(-1);
    const cancel = () => {
      if (pending && dialogs.pending.some(d => d.dialogId === pending.dialogId)) dialogs.answer(pending.dialogId, undefined);
    };
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      if (!await decision || signal?.aborted || this.ended || this.transferred) return "Transfer cancelled.";
      if (!peers().includes(peer) || name !== peer.transferLabel)
        return "The destination changed. Ask again.";
      if (!sending) return JSON.stringify({ report: text });
      if (busy !== peer.busy) return "The session changed state. Ask again.";
      if (busy) peer.enqueue(text, steering ? "steer" : "followUp", steering);
      else peer.send(text);
      return steering ? "Steering sent." : busy ? "Instruction queued." : "Instruction sent.";
    } finally {
      signal?.removeEventListener("abort", cancel);
    }
  };

  /** True while a turn, drafting turn, or delegated worker runs. */
  get busy(): boolean {
    return this.running !== undefined || this.session.workers.list().length > 0;
  }

  /** Whether the current turn, or the last one until the next starts, changed files (a `file_changed` event, ticket 08). */
  get writing(): boolean {
    return this.wrote;
  }

  /** The session's extensions, loaded at its start, with the commands they registered. */
  get extensions(): SessionExtensions {
    return this.session.extensions;
  }

  /**
   * Every question waiting for the developer, each with the id its answer names (#11): the permission prompt (its
   * tool call id), the budget question (its `questionId`), the extensions' dialogs (their ids), the workflow gate
   * (`workflow/stage`). An answer is routed to the question its id names, never by when it came.
   */
  get pendingQuestions(): PendingQuestion[] {
    const questions: PendingQuestion[] = [];
    if (this.prompt) {
      const { toolCallId, worker } = this.prompt;
      questions.push({ id: toolCallId, kind: "permission", toolCallId, ...(worker !== undefined ? { worker } : {}) });
    }
    if (this.budgetAsk) questions.push({ id: this.budgetAsk.questionId, kind: "budget", questionId: this.budgetAsk.questionId });
    for (const dialog of this.pendingDialogs) questions.push({ id: dialog.dialogId, kind: "dialog", dialogId: dialog.dialogId, by: dialog.by });
    const gate = this.pendingGate;
    if (gate) questions.push({ id: `${gate.name}/${gate.stage}`, kind: "gate", workflow: gate.name, stage: gate.stage });
    return questions;
  }

  /** The permission prompt waiting for an answer, if any. */
  get pendingPrompt(): PendingPrompt | undefined {
    if (!this.prompt) return undefined;
    // The page shows a write's or an edit's prompt as a diff, so it needs the arguments and the file as it was;
    // for a shell call, the prefix "always" proposes.
    const { toolCallId, name, description, arguments: args, previous, proposal, worker } = this.prompt;
    return {
      toolCallId,
      name,
      description,
      arguments: args,
      ...(previous !== undefined ? { previous } : {}),
      ...(proposal !== undefined ? { proposal } : {}),
      ...(worker !== undefined ? { worker } : {}),
    };
  }

  /** The skills whose bodies this session's system prompt holds (`Session.alwaysOn`, issue #101). */
  get alwaysOn(): readonly { name: string; path: string }[] {
    return this.session.alwaysOn;
  }

  /** The skills that are commands in this session (`Session.skills`). */
  get skills(): readonly Skill[] {
    return this.session.skills;
  }

  commandsChanged(commands: import("./slash-command.ts").SlashCommand[]) {
    this.broadcast({ type: "commands_changed", commands });
  }

  refreshSkills(): { count: number; notices: string[] } {
    this.refuseUnlessIdle();
    return this.session.refreshSkills();
  }

  /** The workflow gate waiting for the developer's approval (milestone thirteen, ticket 04), if any. */
  get pendingGate(): PendingGate | undefined {
    return this.session.pendingGate;
  }

  /**
   * `/workflow <name> [request]` (ticket 03): start a workflow, its first stage's turn running, as a skill
   * runs. Refused while a turn runs; the runner's `WorkflowError` for a workflow that cannot start.
   */
  startWorkflow(name: string, request: string): void {
    this.refuseUnlessIdle();
    // A drafting failure's choice lapses once a workflow starts.
    const started = this.studio.startWorkflow(name, request, this.cwd, () => { this.handoff = undefined; });
    if ("plan" in started) this.trackPlan(started.plan);
    else this.track(started.turn.then(() => this.afterTurn()));
  }

  /** `/workflow stop`: the running workflow stops where it stands. */
  stopWorkflow(): void {
    this.refuseUnlessIdle();
    this.studio.stopWorkflow();
  }

  /**
   * The developer's answer at the gate (ticket 04), from the app's gate prompt: the only route by which
   * `qm serve` passes a gate. Approved, the next stage's turn starts. Refused while a turn runs; the
   * runner's `WorkflowError` when no gate waits, or the one waiting is another stage's.
   */
  answerGate(stage: string, decision: "approved" | "rejected", revision?: number): void {
    this.refuseUnlessIdle();
    // The original API could identify the first claim by stage alone.
    if ((this.pendingGate?.revision ?? 0) > 1 && revision === undefined) throw new WorkflowError("Refresh this gate before answering.");
    this.session.answerGate(stage, decision, "app", revision);
    this.owner.changed(this);
    const work = this.studio.gateAnswered(decision === "approved");
    if (work) this.track(work);
    else if (this.studio.stageWaiting) this.track(this.afterTurn());
  }

  /** The extensions' dialogs waiting for an answer (ticket 04), oldest first. */
  get pendingDialogs(): AskedDialog[] {
    return this.session.extensions.dialogs.pending;
  }

  /**
   * Answer an extension's dialog (ticket 04); undefined answers none, as Cancel
   * does. Throws `UnknownDialog`, `DialogAlreadyAnswered` or `AnswerDoesNotFit` (dialogs.ts).
   */
  answerDialog(dialogId: string, answer: DialogAnswer): void {
    this.session.extensions.dialogs.answer(dialogId, answer);
  }

  /** The reply streamed so far and not yet recorded (`Session.replyInProgress`). */
  get replyInProgress(): string {
    return this.session.replyInProgress;
  }

  /** The Handoff being drafted, or the drafting failure waiting for the developer's choice, if any. */
  get pendingHandoff(): PendingHandoff | undefined {
    return this.handoff;
  }

  /** The budget question waiting for an answer, if any (milestone twelve, ticket 03). */
  get pendingBudget(): PendingBudget | undefined {
    if (!this.budgetAsk) return undefined;
    const { give: _give, ...asked } = this.budgetAsk;
    return asked;
  }

  /**
   * Answer the budget question: raise the budget by `by` (a positive amount, in its unit) or stop. `questionId`, when
   * given, names the question answered (`budget_asked.questionId`); left out, the answer goes to the one waiting.
   * Refused with `NoBudgetQuestion` when none waits, or when the one waiting is not the question named.
   */
  answerBudget(answer: { raise: number } | "stop", questionId?: string): void {
    const asked = this.budgetAsk;
    if (!asked?.give) throw new NoBudgetQuestion(`no budget question waits in session ${this.id}`);
    if (questionId !== undefined && asked.questionId !== questionId) throw new NoBudgetQuestion(`no budget question ${questionId} waits in session ${this.id}`);
    asked.give(answer === "stop" ? "stop" : String(answer.raise));
  }

  /**
   * The runner's `readAnswer`: waits for `answer`, or for an interrupt (undefined). `question` names the question
   * read for, a permission prompt's tool call id or a budget question's id (#11), and the read is that question's
   * alone. A read naming none (an older caller) takes the budget question waiting unread, else the prompt.
   */
  private readAnswer(signal?: AbortSignal, question?: string): Promise<string | undefined> {
    const budget = this.budgetAsk;
    const prompt = this.prompt;
    const asked = question === undefined
      ? (budget && !budget.give ? budget : prompt)
      : budget?.questionId === question ? budget : prompt?.toolCallId === question ? prompt : undefined;
    // No such question waits (an interrupt took it, or it was never told): no answer, as a prompt with no client.
    if (!asked || signal?.aborted) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      const onAbort = () => give(undefined);
      const give = (answer: string | undefined) => {
        signal?.removeEventListener("abort", onAbort);
        asked.give = undefined;
        resolve(answer);
      };
      asked.give = give;
      signal?.addEventListener("abort", onAbort);
    });
  }

  /**
   * Answer the waiting prompt for `toolCallId`, as typing y, n or a answers it
   * on the command line. "always" allows the call and saves a rule in the
   * project's `.quartermaster/permissions.json`: for a shell call, for commands
   * starting with `prefix`, or the prefix the command line would propose when
   * none is given. Refused with `PromptAlreadyDecided` for a prompt already
   * decided, and with `UnknownPrompt` for one never asked.
   */
  answer(toolCallId: string, answer: PermissionAnswer, prefix?: string, desktopAnswer?: string): void {
    const prompt = this.prompt;
    if (prompt?.toolCallId === toolCallId && prompt.give) {
      if (prompt.name === "windows_desktop") prompt.give(answer === "allow" ? desktopAnswer : undefined);
      else if (answer !== "always") prompt.give(answer === "allow" ? "y" : "n");
      else if (prompt.name !== "shell") prompt.give("always");
      else {
        const command = String((prompt.arguments as { command?: unknown } | undefined)?.command ?? "");
        const chosen = prefix ?? proposePrefix(command);
        // A command with no prefix to propose: allowed, with no rule saved.
        prompt.give(chosen ? `always ${chosen}` : "y");
      }
      return;
    }
    if (this.asked.has(toolCallId)) throw new PromptAlreadyDecided(`the permission prompt for ${toolCallId} has already been decided`);
    throw new UnknownPrompt(`no permission prompt ${toolCallId} in session ${this.id}`);
  }

  /** Hear every event from now on. Returns the function that stops listening. */
  subscribe(listener: StreamListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private broadcast(event: StreamEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (error) {
        // A broken subscriber must not prevent delivery to the others or cleanup.
        this.listeners.delete(listener);
        console.error(`qm serve: session ${this.id} listener failed: ${(error as Error).stack ?? error}`);
      }
    }
  }

  /**
   * Record a decision made about the session from outside its turns (a restore of its
   * changes, milestone eight) in its own record, so its numbering stays its own. Refused
   * with `TurnRunning` while a turn runs and `SessionEnded` once it has ended. `fields`
   * is called only once the event can be recorded: the work it describes is done there.
   */
  recordBetweenTurns(type: string, fields: () => Record<string, unknown>): SessionEvent {
    this.refuseUnlessIdle();
    const event = this.session.record.append(type, fields());
    if (type === "restored") this.filesChanged();
    return event;
  }

  /**
   * Record several events at once from outside its turns, as `recordBetweenTurns` records one: an accepted
   * worker's changes (milestone ten, ticket 06). `make` is called only once they can be recorded, and does
   * the work they describe; nothing runs between its events.
   */
  recordAllBetweenTurns(make: () => readonly { type: string; fields: Record<string, unknown> }[]): SessionEvent[] {
    this.refuseUnlessIdle();
    const events = make().map(({ type, fields }) => this.session.record.append(type, fields));
    if (events.some(event => event.type === "file_changed" || event.type === "restored")) this.filesChanged();
    return events;
  }

  // A state change is not a completed check. In particular, acceptance
  // starts a real verification immediately after the files are recorded.
  private filesChanged(): void {
    this.session.revalidatePendingGate();
    this.verdictChanged();
  }

  private verdictPending = false;

  /** Tell the app the verdict changed, once for the events recorded together (a result's changes, a restore). */
  private verdictChanged(): void {
    if (this.verdictPending) return;
    this.verdictPending = true;
    setTimeout(() => {
      this.verdictPending = false;
      this.broadcast({ type: "verdict_changed" });
    }, 0);
  }

  /** Whether the session has checks to run (milestone nine): the settings' list, read at its start. */
  get hasChecks(): boolean {
    return this.session.checks.length > 0;
  }

  /** Refused while a turn runs or once the session has ended. */
  private refuseUnlessIdle(): void {
    if (this.ended) throw new SessionEnded(`session ${this.id} has ended`);
    if (this.running) throw new TurnRunning(`a turn is running in session ${this.id}; wait for it to end`);
  }

  /** Run `work` as the session's running turn: messages are refused until it is over. */
  private track(work: Promise<unknown>): void {
    const turn = work
      .then(
        () => {},
        (error) => {
          this.unsafeToResume = true;
          // The runner reports provider failures as events; this is anything else.
          console.error(`qm serve: a turn of session ${this.id} failed: ${(error as Error).stack ?? error}`);
          this.broadcast({ type: "failure", text: `qm: ${(error as Error).message ?? error}` });
        },
      )
      .finally(() => {
        this.running = undefined;
        // Consume once, after the whole tracked turn (including follow-ups and checks).
        const queued = this.studio.takeQueuedResume();
        const safe = !this.unsafeToResume && !this.ended && !this.handoff && !this.session.handoffDue && !this.session.pendingGate;
        this.unsafeToResume = false;
        if (queued && !this.ended) {
          if (safe && queued.usable) {
            try {
              this.controlPlan("resume", queued.id, queued.limits);
            } catch {
              this.announceResume();
            }
          } else this.announceResume();
        }
        this.owner.changed(this);
      });
    this.running = turn;
    this.wrote = false;
    this.owner.changed(this);
  }

  /** Start a turn with the developer's message; refused while one runs. Returns once the turn has started, not ended. */
  answerGoal(decision: string, text: string) {
    this.refuseUnlessIdle();
    try { this.trackPlan(this.studio.answer(decision, text)); }
    catch (error) { throw new SwitchRefused((error as Error).message); }
  }

  send(text: string, images?: ChatImage | ChatImage[]): void {
    this.refuseUnlessIdle();
    const list = Array.isArray(images) ? images : images ? [images] : [];
    if (list.length > 0 && !this.session.acceptsChatImages) {
      throw new SwitchRefused(`${this.model} does not support image attachments. Choose a model that accepts images.`);
    }
    // A drafting failure's choice lapses once the developer carries on, as in `qm run`.
    this.handoff = undefined;
    this.track(this.session.turn(text, undefined, undefined, list).then(() => this.afterTurn()));
  }

  /**
   * Run the checks (milestone nine, ADR-0022), as `/verify` and the Verify button do: the session is busy
   * meanwhile, a check needing approval asks as a shell call would, and each result is recorded and told on
   * the stream (`checks_started`, `check_run`, `checks_ended`). Refused while a turn runs.
   */
  verify(): void {
    this.refuseUnlessIdle();
    this.track(this.session.runChecks());
  }

  /** The verdict now (milestone nine, ticket 05), judged on the session's own checks and its folder's HEAD. */
  verdict(): Verdict {
    return this.session.verdict();
  }

  /** The verdict as the app shows it, from the session's ledger, without reading its record. */
  verdictView(): VerdictView {
    return this.session.verdictView();
  }

  /** Run a skill as a command (ticket 06), as `send` sends a message; refused while a turn runs. */
  /** A message that sets up a run (ADR-0037). */
  planRun(pick: PlanPick, request: string): void {
    if (this.chatOnly) throw new Error("Start a project session to set up a run.");
    this.refuseUnlessIdle();
    const { saved, project } = library(this.cwd);
    const template = pick.name === undefined ? undefined : findTemplate(pick.name, saved, project);
    if (pick.name !== undefined && !template) throw new Error(`There is no workflow named ${pick.name}.`);
    this.handoff = undefined;
    this.track(this.session.planRun(pick, request, template).then(() => this.afterTurn()));
  }

  runSkill(name: string, args: string): void {
    this.refuseUnlessIdle();
    this.handoff = undefined;
    this.track(this.session.runSkill(name, args).then(() => this.afterTurn()));
  }

  /**
   * A turn an extension's `sendMessage(..., { triggerTurn: true })` started (ticket 03): the session's
   * turn like any other, once none runs; none once the session has ended.
   */
  private extensionTurn(run: () => Promise<boolean>): void {
    if (this.ended) return;
    if (this.running) {
      void this.running.then(() => this.extensionTurn(run));
      return;
    }
    this.track(run().then(() => this.afterTurn()));
  }

  private transferring = false;
  private transferred = false;

  async transferJobs(sessions: LiveSessions) {
    const relay = !this.ended && this.running && !this.unsafeToResume && !this.handoff &&
      !this.studio.state && !this.session.workflowNow && !this.correction && this.session.transferLead();
    if (!relay) throw new TurnRunning("Hand off when the lead is waiting for jobs and the message queue is empty.");
    this.transferring = true;
    try {
      const preview = prepareLiveLeadHandoff(this.session, relay.jobs.length);
      const next = await sessions.startFromHandoff(preview.handoff, {
        liveLead: relay, autoContinueCount: 0,
        beforeFirstTurn: session => {
          preview.commit(session.record.sessionId);
          this.transferred = true;
        },
      });
      this.broadcast({ type: "handoff_started", startedSessionId: next.id, auto: true });
      return next;
    } finally {
      this.transferring = false;
      relay.release(this.transferred);
    }
  }

  /**
   * The automatic trigger, between turns only, as `qm run` checks it: while
   * the last turn ended at or past `handoff.contextShare`, draft a Handoff
   * before the next message is taken. A drafting turn clears it.
   */
  private async afterTurn(): Promise<void> {
    if (this.transferred) {
      this.session.end("handoff");
      this.ended = "handoff";
      this.close("handoff");
      return;
    }
    if (!this.ended && !this.unsafeToResume && this.session.heldLeadReports()) {
      const handoff = buildHandoffByRules(this.session);
      this.handedOff(handoff);
      this.close("handoff");
      return;
    }
    for (;;) {
      const due = this.session.handoffDue;
      if (due) await this.draft(due);
      // Milestone thirteen: a workflow stage started (its checks passed with no gate, or its gate approved) runs its turn.
      else if (this.studio.stageWaiting) await this.session.runWorkflowStage();
      else return;
    }
  }

  /** The suggestion for the turn last ended, asked for once however many pages show the session. */
  private suggested: { turn: number; text: Promise<string | undefined> } | undefined;

  /** What the developer is likely to send next (ADR-0033); undefined while anything runs or waits, or when it is off. */
  suggestion(): Promise<string | undefined> {
    const idle = !this.running && !this.ended && !this.handoff && !this.session.handoffDue && !this.session.pendingGate && !this.studio.stageWaiting;
    // `QM_SUGGESTIONS=0` leaves them out, as the tests do: most count a session's requests.
    if (!idle || process.env.QM_SUGGESTIONS === "0" || !loadSettings().settings.desktop.suggestions) return Promise.resolve(undefined);
    const turn = this.session.turnCount;
    if (this.suggested?.turn !== turn) this.suggested = { turn, text: this.session.suggest().catch(() => undefined) };
    return this.suggested.text;
  }

  /** A lead may reserve its pending worker reports for the successor. */
  requestHandoff(): void {
    if (this.chatOnly) throw new SwitchRefused("Start a project session to use Handoffs.");
    if (!this.ended && this.running && !this.handoff && !this.studio.stageWaiting &&
        !this.session.workflowNow && !this.correction && this.session.holdLeadReports()) return;
    this.refuseUnlessIdle();
    this.track(this.draft());
  }

  /** The drafting turn (`requestHandoff`, the core operation), told to the streams as it goes. */
  private async draft(trigger?: HandoffTrigger, goal?: Progress): Promise<void> {
    const decision = trigger ? this.session.autoContinueDecision : undefined;
    const automatic = decision?.do === "start" ? { automatic: true as const } : {};
    if (automatic.automatic) this.carrying.openForTurn();
    this.handoff = { state: "drafting", ...automatic };
    this.broadcast({ type: "handoff_drafting", ...automatic, label: HANDOFF_REQUESTED, text: this.session.handoffPrompts.handoff.text, ...(trigger ? { trigger: describeTrigger(trigger) } : {}) });
    let result;
    try {
      const finish = goal && boundHandoffTurn(this.session, goal);
      try {
        result = await requestHandoff(this.session);
      } finally {
        finish?.();
      }
    } catch (error) {
      // Not a provider failure (those come back as results): nothing is being drafted any more.
      this.handoff = undefined;
      this.returnCarried();
      throw error;
    }
    if (!result.ok) {
      this.returnCarried();
      if (result.reason === "failed") {
        this.handoff = { state: "failed", reason: "failed", error: result.error };
        this.broadcast({ type: "handoff_not_drafted", reason: "failed", error: result.error });
      } else {
        this.handoff = result.reason === "no_text" ? { state: "failed", reason: "no_text" } : undefined;
        this.broadcast({ type: "handoff_not_drafted", reason: result.reason });
      }
      return;
    }
    // Ended at the context limit with no question asked: a Handoff by fixed rules from `requestHandoff` itself.
    this.handedOff(result.handoff, result.handoff.drafted === "rules");
    // Only an automatic Handoff auto-continues, and not once the developer has ended the session meanwhile.
    if (trigger && decision && this.ended === "handoff") {
      if (decision.do === "limit") {
        this.broadcast({ type: "auto_continue_stopped", limit: decision.limit, text: describeAutoContinueStop(decision.limit) });
      } else if (!goal || hasGoalBudget(goal)) {
        const started = await this.owner.continueFrom(result.handoff, trigger, decision, session => {
          if (!this.carrying.open) return;
          const carried = this.carrying.close();
          if (carried.length) {
            session.queue.openForTurn();
            for (const item of carried) session.queue.add(item.text, item.kind, item.by, item.images ?? item.image);
          }
        }, goal?.id);
        if (started) this.broadcast({ type: "handoff_started", startedSessionId: started.id, auto: true });
      }
    }
    this.returnCarried();
    this.close("handoff");
  }

  private returnCarried() {
    const queue = this.carrying.close();
    if (queue.length) this.broadcast({ type: "handoff_returned", queue });
  }

  /**
   * After a drafting failure, the developer's other choice: the Handoff built
   * by fixed rules (`buildHandoffByRules`), which ends the session. Refused
   * with `NoDraftingFailure` unless that choice waits.
   */
  buildByRules(): Handoff {
    if (this.ended || this.running || this.handoff?.state !== "failed") {
      throw new NoDraftingFailure(`no drafting failure waits for a choice in session ${this.id}; ask for a Handoff first`);
    }
    const handoff = buildHandoffByRules(this.session);
    this.handedOff(handoff);
    this.close("handoff");
    return handoff;
  }

  /** The Handoff is recorded and the runner session has ended with it: the streams hear it before `session_ended`. */
  private handedOff(handoff: Handoff, contextLimit = false): void {
    this.handoff = undefined;
    this.ended ??= "handoff";
    this.broadcast({ type: "handoff_ready", handoff: { ...handoff, startedSessionId: null }, ...(contextLimit ? { contextLimit: true as const } : {}) });
  }

  /** The messages queued for the running turn (ticket 05), oldest first. */
  get queued(): QueuedMessage[] {
    return this.carrying.open ? this.carrying.items : this.session.queue.items;
  }

  /**
   * Queue a steer or a follow-up for the running turn (`Session.queue`); the
   * streams hear `queue_changed`. Refused with `SessionEnded`, or `QueueClosed`
   * while no turn of the developer's runs to take it.
   */
  enqueue(text: string, kind: QueueKind, immediate = false, images?: ChatImage | ChatImage[]): QueuedMessage {
    if (this.transferring || this.transferred) throw new SwitchRefused("The lead is handing off. Send this message in the new session.");
    const list = Array.isArray(images) ? images : images ? [images] : [];
    if (list.length > 0 && !this.session.acceptsChatImages) throw new SwitchRefused(`${this.model} does not support image attachments. Choose a model that accepts images.`);
    if (list.length > 0 && this.queued.some(item => item.images?.length || item.image)) throw new SwitchRefused("Screenshots are already queued. Wait for delivery or remove them first.");
    if (this.carrying.open) return this.carrying.add(text, kind, undefined, list);
    if (this.ended) throw new SessionEnded(`session ${this.id} has ended`);
    const queued = this.session.queue.add(text, kind, undefined, list);
    if (kind === "steer" && immediate) this.session.steerNow();
    return queued;
  }

  steerQueued(id: string): boolean {
    if (this.transferring || this.transferred || this.ended) return false;
    if (this.carrying.open) return this.carrying.promote(id);
    if (!this.session.queue.promote(id)) return false;
    this.session.steerNow();
    return true;
  }

  /** Change a queued message's text; false when none waits with this id. */
  editQueued(id: string, text: string): boolean {
    return (this.carrying.open ? this.carrying : this.session.queue).edit(id, text);
  }

  /** Take a queued message out; false when none waits with this id. */
  removeQueued(id: string): boolean {
    return (this.carrying.open ? this.carrying : this.session.queue).remove(id);
  }

  /** Stop the running turn, as Ctrl+C does; see `Session.interrupt`. */
  interrupt(byUser = false) {
    if (this.running) this.unsafeToResume = true;
    if (this.correction) {
      this.correction.abort();
      this.session.interrupt(byUser);
      return "interrupted" as const;
    }
    if (this.studio.pauseIfRunning()) return "interrupted" as const;
    return this.session.interrupt(byUser);
  }

  /** Only count changes belong on the session list, not streamed output. */
  background?: number;
  stopBackgroundJob(id: number, startedAt: number) { return this.session.stopBackgroundJob(id, startedAt); }
  get backgroundJobs() { return this.session.backgroundJobs; }

  get workers(): RunningWorker[] {
    return this.session.workers.list();
  }

  private correction?: AbortController;
  correctWorker(job: import("../studio.ts").Assignment) {
    this.refuseUnlessIdle();
    if (this.chatOnly || this.session.pendingGate || this.session.handoffDue || this.studio.state)
      throw new Error("Finish the current workflow or Handoff before starting a correction.");
    const controller = this.correction = new AbortController();
    this.track(this.session.assignWorkers([job], controller.signal, true)
      .finally(() => { this.correction = undefined; }));
  }

  steerWorker(workerId: string, text: string): boolean {
    return this.session.workers.steer(workerId, text);
  }

  /** Cancel one of its running workers: it stops, keeps its worktree and record, and reports what it had (ticket 05). */
  cancelWorker(workerId: string): CancelOutcome {
    return this.session.workers.cancel(workerId);
  }

  /**
   * End the session with `reason`: a running turn is interrupted (and
   * recorded as such) and waited for, then `session_end` is recorded, every
   * stream hears `session_ended` and is closed. A session a Handoff ended while
   * waiting keeps reason `handoff`.
   */
  end(reason: EndReason): Promise<void> {
    if (this.ending) return this.ending;
    if (this.ended) return Promise.resolve();
    this.ended = reason;
    this.ending = Promise.resolve().then(async () => {
      try {
        // A dialog waiting answers undefined first (ticket 04): a turn whose tool waits on one could not end otherwise.
        this.session.extensions.dialogs.end();
        if (this.running) {
          this.interrupt();
          await this.running;
        }
        // Ended by the developer: an extension's `session_ending` handler may run one more turn first (ticket 03).
        if (reason === "user_exit" && this.session.extensions.events.handles("session_ending")) {
          this.track(this.session.ending(reason));
          await this.running;
        }
        this.session.end(reason);
      } finally {
        this.close(reason);
      }
    });
    return this.ending;
  }

  /** Tell every stream the session has ended, close them, and leave the registry. Once only. */
  private close(reason: EndReason): void {
    if (this.closed) return;
    this.closed = true;
    this.broadcast({ type: "session_ended", reason });
    this.listeners.clear();
    this.owner.forget(this, reason);
  }
}

/** Every session this core is running, by id. */
export class LiveSessions {
  private readonly sessions = new Map<string, LiveSession>();
  private readonly watchers = new Set<LiveChangeListener>();
  /** The status each running session was last told as, so a change is told once. */
  private readonly told = new Map<string, string>();

  constructor(private readonly options: { autoContinue?: AutoContinue } = {}) {}

  /**
   * Hear every session this core starts (from scratch, from a Handoff or by
   * continuing one), each change in where one stands, and each end. Returns
   * the function that stops listening.
   */
  watch(listener: LiveChangeListener): () => void {
    this.watchers.add(listener);
    return () => this.watchers.delete(listener);
  }

  private tell(change: LiveChange): void {
    for (const watcher of this.watchers) watcher(change);
  }

  private readonly deletionWatchers = new Set<(id: string) => void>();

  /** Hear each session deleted through this core (`DELETE /api/sessions/:id`). Returns the function that stops listening. */
  watchDeletions(listener: (id: string) => void): () => void {
    this.deletionWatchers.add(listener);
    return () => this.deletionWatchers.delete(listener);
  }

  /** Called once a session's record has gone to the trash (delete.ts), so every open list drops it. */
  deleted(id: string): void {
    for (const watcher of this.deletionWatchers) watcher(id);
  }

  private readonly workerWatchers = new Set<WorkerChangeListener>();
  /** The workers running now, by chief: each one's record, until its chief's `delegate` result. */
  private readonly runningWorkers = new Map<string, Map<string, string>>();

  workerReviewed(chief: string, record: string) {
    for (const watcher of this.workerWatchers) watcher({ type: "reviewed", chief, id: chief, record });
  }

  watchWorkers(listener: WorkerChangeListener): () => void {
    this.workerWatchers.add(listener);
    return () => this.workerWatchers.delete(listener);
  }

  /** Whether a worker is running now, in a chief this core runs. */
  workerRunning(id: string): boolean {
    return [...this.runningWorkers.values()].some((workers) => workers.has(id));
  }

  /** Called by a live session when its `delegate` started a worker. */
  workerStarted(chief: string, worker: { sessionId: string; record: string }): void {
    const workers = this.runningWorkers.get(chief) ?? new Map<string, string>();
    workers.set(worker.sessionId, worker.record);
    this.runningWorkers.set(chief, workers);
    for (const watcher of this.workerWatchers) watcher({ type: "started", chief, id: worker.sessionId, record: worker.record });
  }

  /** Retire each worker independently. Session shutdown also clears any remaining workers. */
  workersReported(chief: string, workerId?: string): void {
    const workers = this.runningWorkers.get(chief);
    if (!workers) return;
    for (const [id, record] of workers) {
      if (workerId && workerId !== id) continue;
      workers.delete(id);
      for (const watcher of this.workerWatchers) watcher({ type: "ended", chief, id, record });
    }
    if (!workers.size) this.runningWorkers.delete(chief);
  }

  /** A session now running in this core: kept, its folder counted as used, and told. */
  private register(live: LiveSession): LiveSession {
    this.sessions.set(live.id, live);
    this.told.set(live.id, JSON.stringify(liveStatus(live)));
    if (!live.chatOnly) useFolder(live.cwd);
    this.tell({ type: "started", live });
    return live;
  }

  /** Only publish changes to the session summary. */
  changed(live: LiveSession): void {
    if (this.sessions.get(live.id) !== live) return;
    const status = liveStatus(live);
    const key = JSON.stringify(status);
    if (this.told.get(live.id) === key) return;
    this.told.set(live.id, key);
    this.tell({ type: "status", live, ...status });
  }

  /** Called by a live session when it switched model (ADR-0018). */
  modelChanged(live: LiveSession): void {
    if (this.sessions.get(live.id) !== live) return;
    this.tell({ type: "model", live });
  }

  start(options: StartOptions): LiveSession {
    const { connection, cwd, permissionLevel, settings, extensions, thinking, worktree } = options;
    const live = new LiveSession(
      (hooks) => ({
        session: new Session({ connection, cwd, permissionLevel, settings, extensions, ...hooks, ...desktopReader(hooks), ...(thinking ? { thinking } : {}), ...(worktree ? { worktree } : {}) }),
        provider: connection.provider,
        model: connection.model.id,
        cwd,
        permissionLevel,
      }),
      this,
    );
    return this.register(live);
  }

  /**
   * Start a live session from a Handoff (`startFromHandoff`, the core
   * operation), its first turn, the Handoff text, already running. Throws as
   * that does: `HandoffAlreadyStarted` for a second start, `GatewayError`
   * when the provider cannot be reached.
   */
  async startFromHandoff(handoff: Handoff, choices: HandoffChoices, goalId?: string): Promise<LiveSession> {
    const relay = relayHooks();
    let boundedGoal: Progress | undefined;
    let finish: (() => void) | undefined;
    const started = await startFromHandoff(handoff, {
      ...choices,
      beforeFirstTurn: session => {
        choices.beforeFirstTurn?.(session);
        const bound = bindHandoffGoal(session, goalId);
        boundedGoal = bound?.run;
        finish = bound?.finish;
      },
      ...relay.hooks,
      ...desktopReader(relay.hooks),
    });
    const live = new LiveSession((hooks) => {
      relay.attach(hooks);
      return {
        session: started.session,
        provider: choices.provider ?? handoff.provider,
        model: choices.model ?? handoff.model,
        cwd: choices.cwd ?? handoff.cwd,
        permissionLevel: choices.permissionLevel ?? handoff.permissionLevel,
        firstTurn: finish ? started.firstTurn.finally(finish) : started.firstTurn,
        boundedGoal,
      };
    }, this);
    relay.release();
    return this.register(live);
  }

  /**
   * Continue an ended session as a live session (`continueSession`, the core
   * operation `qm run --continue` calls): its record gets `session_resumed`
   * and the session waits for its next message. Throws as that does:
   * `CannotContinue` (a session this core is running counts as running),
   * `GatewayError` when the provider cannot be reached.
   */
  async continueSession(id: string): Promise<LiveSession> {
    // As for a start from a Handoff, the core makes the runner session, so its events reach the live session through a relay.
    const relay = relayHooks();
    let lastReply = "";
    const session = await continueSession(id, {
      onHistory: events => { lastReply = completedReply(events.findLast(e => e.type === "assistant_message" || e.type === "user_message")); },
      ...relay.hooks,
      ...desktopReader(relay.hooks),
      isRunning: (sessionId) => this.sessions.has(sessionId),
    });
    const live = new LiveSession((hooks) => {
      relay.attach(hooks);
      return { session, lastReply, ...session.runsOn };
    }, this);
    relay.release();
    return this.register(live);
  }

  /** Auto-continue after an automatic Handoff (ticket 06's `AutoContinue`): the session started, or undefined to wait. */
  async continueFrom(handoff: Handoff, trigger: HandoffTrigger, decision: AutoContinueDecision, beforeFirstTurn: (session: Session) => void, goalId?: string): Promise<LiveSession | undefined> {
    const choices = (this.options.autoContinue ?? followDecision)(handoff, trigger, decision);
    if (!choices) return undefined;
    try {
      return await this.startFromHandoff(handoff, { ...choices, beforeFirstTurn }, goalId);
    } catch (error) {
      // The Handoff stays unstarted; the developer can start it from the session's view.
      console.error(`qm serve: auto-continue from session ${handoff.sessionId} failed: ${(error as Error).message ?? error}`);
      return undefined;
    }
  }

  /** Called by a live session once it has ended. */
  forget(live: LiveSession, reason: EndReason): void {
    if (this.sessions.get(live.id) !== live) return;
    this.sessions.delete(live.id);
    this.told.delete(live.id);
    // Workers left running by a chief that ended without its `delegate` result (an interrupted turn) end with it.
    this.workersReported(live.id);
    this.tell({ type: "ended", live, reason });
  }

  /** The running session with this id, or undefined. */
  get(id: string): LiveSession | undefined {
    return this.sessions.get(id);
  }

  list(): LiveSession[] {
    return [...this.sessions.values()];
  }

  /** End every running session with `reason`, as when the app closes. */
  async endAll(reason: EndReason): Promise<void> {
    const results = await Promise.allSettled(this.list().map((live) => live.end(reason)));
    const failures = results.flatMap((result) => result.status === "rejected" ? [result.reason] : []);
    if (failures.length) throw new AggregateError(failures, "could not end all sessions");
  }
}
