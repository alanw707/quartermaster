import { revealLength } from "./streaming-markdown.ts";
import { cancelFrame, nextFrame, smooth, StreamBuffer } from "./stream-buffer.ts";
import { reduceLiveEvent, type LiveEffect, type LiveState, type ModelChoice, type WorkerView } from "./live-events.ts";
export type { ContextWindow, ModelChoice, WorkerView } from "./live-events.ts";
import type { SessionDetail } from "../../src/serve/sessions-api.ts";
/** Each open tab keeps its own session and event stream, even when hidden. */
import { answerableDecisionKey, goalRequest, quickGoal } from "../../src/studio.ts";
import { pickLabel, pickWords, type PlanPick } from "../../src/plan-draft.ts";
import type { LiveWireEvent } from "../../src/serve/live-api.ts";
import { batch, signal, type Signal } from "@preact/signals";
import { api, ApiProblem, post } from "../api.ts";
import { followTab } from "./live-channel.ts";
import { messageOf, type Money } from "../format.ts";
import { asOp } from "../../src/tools/file-op.ts";
import { CHAT_IMAGE_TYPES, MAX_CHAT_IMAGE_BYTES, MAX_CHAT_IMAGES, isChatImage, type ChatImage } from "../../src/chat-image.ts";
import { commandIn, type SlashCommand } from "./composer.ts";
import { handoffPath, readyHandoff, type ReadyHandoff } from "./handoff.ts";
import { go, route } from "./route.ts";
import type { Prompt } from "../components/permission-prompt.tsx";
import type { BudgetQuestion } from "../components/budget-prompt.tsx";
import type { AskedDialog, DialogAnswer, Toast } from "../components/dialog.tsx";
import type { PreviousContent } from "../components/tool-card.tsx";
import type { StartFactsBody } from "../components/common.tsx";
import type { TurnProgress, TurnTokens } from "./working-line.ts";
import type { VerdictView } from "./verification.ts";
import type { CheckActivity } from "../../src/checks/activity.ts";
import type { GateView } from "../components/workflow-gate.tsx";


/** One line of a live session's log. */
export type LiveEntry =
  /** An item as the record holds it, shown as the past-session view shows it. */
  | { kind: "exchange"; item: any }
  /** A reply: its text grows as pieces arrive, while `streaming`; its unfinished last block is held back till then. */
  | { kind: "reply"; text: Signal<string>; streaming: Signal<boolean>; goalReview?: boolean }
  /** The model thinking (ADR-0017): its summary grows as pieces arrive; `ms` once it has ended. `since`: when it began. */
  | { kind: "thinking"; text: Signal<string>; ms: Signal<number | undefined>; since: number }
  /** A tool call as it is made; its result arrives as an `exchange` item and shows in its card. `previous`: a write's file before (ticket 09). */
  | { kind: "tool"; toolCallId: string; name: string; arguments: unknown; skillName?: string; previous?: PreviousContent }
  /** A line in the command line's words; `cls` is its look (meta, usage, warning, failure). */
  | { kind: "line"; cls: string; text: string; usage?: { tokens: TurnTokens; cost?: Money | "unknown" } }
  /** A permission prompt; `waiting` until it is decided, when its buttons go. */
  | { kind: "prompt"; prompt: Prompt; waiting: Signal<boolean> }
  /** A reached budget's question (milestone twelve, ticket 03); `waiting` until it is answered, when its buttons go. */
  | { kind: "budget"; question: BudgetQuestion; waiting: Signal<boolean> }
  /** After a drafting failure: retry drafting, or build the Handoff by fixed rules. At most one at a time. */
  | { kind: "choices"; reason: string; error?: string };

/** Who else hears each event of an open session, once the session has taken it in, with its state before and after. */
export const sessionEvents = new Set<(session: LiveSession, event: LiveWireEvent, before: LiveState, now: LiveState) => void>();

/** Whether an entry is a tool card (live or recorded): what Ctrl+O opens. */
export const isCard = (entry: LiveEntry): boolean => entry.kind === "tool" || (entry.kind === "exchange" && entry.item?.kind === "tool_call");

/** When each entry was added to the log, for the time a turn took (ui/components/turns.tsx); the record's items carry their own. */
export const addedAt = new WeakMap<LiveEntry, number>();

/** A message queued for the running turn (`QueuedMessage` in src/queue.ts; milestone five, ticket 05). */
export type QueuedMessage = import("../../src/queue.ts").QueuedMessage;
/** The key a budget's question waits under, beside the permission prompts' tool call ids. */
const BUDGET_KEY = "budget:";

/** How long a notification shows. */
const TOAST_MS = 6_000;
let nextToast = 1;



/** A model switch as the app asks for it (`POST /api/sessions/:id/model`): a model, or a role (milestone twelve). */
export type ModelSwitch =
  | { auto: NonNullable<ModelChoice["auto"]> }
  | { provider: string; model: string; role?: undefined; thinking?: string; contextWindow?: number }
  | { role: string; provider?: undefined; model?: undefined; thinking?: string; contextWindow?: number };

function decodeLiveEvent(value: unknown): LiveWireEvent {
  if (!value || typeof value !== "object" || !("type" in value) || typeof value.type !== "string") {
    throw new SyntaxError("the core sent an invalid live event");
  }
  if (value.type === "stream_opened" && (
    !("exchange" in value) || !Array.isArray(value.exchange) ||
    !("session" in value) || !value.session || typeof value.session !== "object" ||
    !("busy" in value.session) || typeof value.session.busy !== "boolean"
  )) throw new SyntaxError("the core sent an invalid session snapshot");
  return value as LiveWireEvent;
}

/** Reuse identical recorded rows so mounted turns keep their keys. */
function reconcileExchange(previous: LiveEntry[], items: readonly unknown[]): LiveEntry[] {
  let common = 0;
  while (common < previous.length && common < items.length) {
    const entry = previous[common]!;
    if (entry.kind !== "exchange" || JSON.stringify(entry.item) !== JSON.stringify(items[common])) break;
    common++;
  }
  if (common === items.length && common === previous.length) return previous;
  const entries = previous.slice(0, common);
  for (let i = common; i < items.length; i++) entries.push({ kind: "exchange", item: items[i] });
  return entries;
}

/** Apply the same privacy boundary on initial load and stream reconnect. */
function visibleExchange(items: SessionDetail["exchange"], continued: boolean, drafting: boolean) {
  const start = drafting ? items.findLastIndex(item => item.kind === "user" && item.requestedBy === "quartermaster") : -1;
  const visible = start < 0 ? items : items.slice(0, start);
  return continued ? visible.filter(item => item.kind !== "user" || item.source !== "handoff") : visible;
}

export class LiveSession {
  /** The record's facts as the session was opened (provider, model, cwd, status), the model kept up to date as it switches (ADR-0018). */
  private readonly facts: Signal<any>;
  get session(): any {
    return this.facts.value;
  }
  /** The model, thinking level and context limit the next message goes with, once the stream has said (ADR-0018). */
  readonly modelChoice = signal<ModelChoice | undefined>(undefined);
  /** The header facts from the record's start: permission level and project files (undefined from an older core). */
  readonly start: StartFactsBody | undefined;
  readonly entries: Signal<LiveEntry[]>;
  /** The Exchange holds a tool card (`isCard`): kept as entries come, so the footer's hint does not read them all. */
  readonly hasCards: Signal<boolean>;
  /** A turn (or a drafting) is running: Send and Hand off wait, Interrupt is offered. */
  readonly busy = signal(false);
  readonly refreshing = signal(false);
  /** The run the next message sets up (ADR-0037), if one was picked. */
  readonly pick = signal<PlanPick | undefined>(undefined);
  /** Wait for the opening snapshot before fetching reports that depend on it. */
  readonly awaitingSnapshot = signal(false);
  readonly connectionNotice = signal("");
  private recoveryTimer?: ReturnType<typeof setTimeout>;
  /** What each tool call still running has printed lately, by call id; gone once its result is in. */
  readonly outputs = signal<ReadonlyMap<string, string>>(new Map());
  /** Why the session ended, once it has (while open or before). */
  readonly ended = signal<string | undefined>(undefined);
  /** The Handoff, once drafted: its panel stays after the session ends. */
  readonly handoff = signal<ReadyHandoff | undefined>(undefined);
  /** The session started from this Handoff. A manual start can change the project and provider. */
  readonly continuedIn = signal<{ id: string; auto: boolean } | undefined>(undefined);
  readonly run = signal<import("../../src/studio.ts").Progress | undefined>();
  /** The message being written. */
  readonly draft = signal("");
  /** What to send next, offered in the empty message box (ADR-0033). */
  readonly suggestion = signal<string | undefined>(undefined);
  private suggestionAsked = 0;

  /** Ask what the developer is likely to send next: only for a page that is looked at, with nothing written yet. */
  private async askSuggestion(): Promise<void> {
    const asked = ++this.suggestionAsked;
    if (document.hidden || this.start?.chatOnly || this.draft.peek()) return;
    try {
      const { text } = await post(this.base + "/suggestion", {}) as { text: string | null };
      if (asked === this.suggestionAsked && text && !this.busy.peek()) this.suggestion.value = text;
    } catch {
      // A guess nobody asked for: without one the box is as it was.
    }
  }

  dropSuggestion(): void {
    this.suggestionAsked++;
    this.suggestion.value = undefined;
  }
  readonly draftImages = signal<ChatImage[]>([]);
  readonly readingImage = signal(false);
  /** The developer's messages in this session, oldest first, for ↑ in the composer (ticket 10). */
  readonly history: Signal<string[]>;
  /** Which of `history` the composer shows while ↑ walks back through it; undefined when not walking. */
  readonly historyAt = signal<number | undefined>(undefined);
  /** The slash commands the core offers this session, once loaded (`loadCommands`). */
  readonly commands = signal<SlashCommand[]>([]);
  private commandsLoad: Promise<void> | undefined;
  /** Messages queued for the running turn, shown as chips above the composer until the loop takes them (ticket 05). */
  readonly queue = signal<QueuedMessage[]>([]);
  /** The workers its `delegate` calls started while this page watched, or were running as it opened, by worker id (milestone ten). */
  readonly reports = signal(0);
  readonly activeChecks = signal<CheckActivity>();
  readonly backgroundJobs = signal<import("../../src/tools/job.ts").JobStatus[]>([]);
  readonly workers = signal<ReadonlyMap<string, WorkerView>>(new Map());
  /** A permission prompt waits for its answer: Enter in the composer goes to it rather than steering (milestone six). */
  readonly asking = signal(false);
  readonly budgetWaiting = signal(false);
  /** The id of the budget question waiting (`budget_asked.questionId`), named by its answer. */
  private budgetQuestionId: string | undefined;
  /** A workflow gate waiting for the developer's approval (milestone thirteen, ticket 04): shown above the composer until answered. */
  readonly gate = signal<GateView | undefined>(undefined);
  /** The extensions' dialogs waiting for an answer, oldest first (ticket 04): the first shows as a modal. */
  readonly dialogs = signal<AskedDialog[]>([]);
  /** The extensions' notifications shown now, as toasts. */
  readonly toasts = signal<Toast[]>([]);
  /** The last problem to tell (a failed request, a lost stream), if any. */
  readonly problem = signal<string | undefined>(undefined);
  readonly commandNotice = signal<string | undefined>(undefined);
  /**
   * Counts the messages this page put in the Exchange as a new turn (Send, a skill, a
   * follow-up delivered): each moves the view once, so the message sits at the top (milestone six).
   */
  readonly sent = signal(0);
  /**
   * The running turn's usage for the Working Line (milestone six): the core's figures after each
   * response, plus what has streamed since, counted locally. Kept after the turn, for its "Last turn" line.
   */
  readonly progress = signal<TurnProgress | undefined>(undefined);
  /**
   * The verdict (milestone nine, ticket 05), for the footer's Verification line, the Checks tab and the
   * "Not verified" mark: loaded as the session opens, and again after checks, a tool's result and a turn.
   */
  readonly verdict = signal<VerdictView | undefined>(undefined);
  private verdictTimer: ReturnType<typeof setTimeout> | undefined;
  private verdictAsked = 0;
  /** When the running turn started (this page saw it), and how long the last one took. */
  turnStartedAt: number | undefined;
  readonly lastTurnMs = signal<number | undefined>(undefined);
  /** Where the Exchange was scrolled when its tab was last shown; undefined until it has been shown. */
  scrollTop: number | undefined;
  followLatest = true;

  private readonly stop = new AbortController();
  /** The reply being streamed, if any, and what of it waits for the next frame. */
  private reply: StreamBuffer | undefined;
  private replyStreaming: Signal<boolean> | undefined;
  /** The thinking streaming now, until its end. */
  private thinking: Extract<LiveEntry, { kind: "thinking" }> | undefined;
  private thinkingText: StreamBuffer | undefined;
  /** The prompts still waiting, by tool call id. */
  private readonly waiting = new Map<string, Signal<boolean>>();

  constructor(
    readonly id: string,
    body: SessionDetail,
  ) {
    this.facts = signal(body.session);
    // The HTTP snapshot can render before stream_opened. Route input correctly in that gap.
    this.busy.value = !!body.session.live?.busy || body.pendingHandoff?.state === "drafting";
    this.start = body.start;
    this.refreshing.value = body.pendingHandoff?.state === "drafting" && !!body.pendingHandoff.automatic;
    const visible = visibleExchange(body.exchange, !!body.session.autoFrom, this.refreshing.peek());
    const entries = visible.map((item): LiveEntry => ({ kind: "exchange", item }));
    this.entries = signal(entries);
    this.hasCards = signal(entries.some(isCard));
    // The developer's own messages so far; not those Quartermaster wrote in their place.
    this.history = signal(
      visible
        .filter((item: any) => item.kind === "user" && item.requestedBy === undefined && typeof item.text === "string")
        .map((item: any) => item.text as string),
    );
  }

  /**
   * Why the session ended, whether while it was open or before it was opened;
   * undefined while it runs, and for a record with no end (interrupted).
   */
  get endReason(): string | undefined {
    return this.ended.value ?? (this.session.status === "ended" ? this.session.endReason : undefined);
  }

  /** The session is running in this core and has not ended: it takes messages. */
  get running(): boolean {
    return this.session.status === "running" && this.ended.value === undefined;
  }

  private get base(): string {
    return `/api/sessions/${encodeURIComponent(this.id)}`;
  }

  /** Follow the session's events until closed. */
  follow(retries = 0): void {
    this.awaitingSnapshot.value = true;
    followTab(`${this.base}/events`, this.stop.signal, value => {
      const event = decodeLiveEvent(value);
      this.apply(event);
      if (event.type === "stream_opened") {
        if (retries) {
          this.connectionNotice.value = "Reconnected. Activity refreshed.";
          this.recoveryTimer = setTimeout(() => { this.connectionNotice.value = ""; }, 4000);
        }
        retries = 0;
      }
    }).then(() => {
      if (this.awaitingSnapshot.peek()) throw new Error("The session stream closed before its first update.");
    }).catch(async (error) => {
      if (this.stop.signal.aborted) return;
      // Restore subscriptions, never replay messages or interruption requests.
      const transient = error instanceof ApiProblem ? error.status === 409 || error.status >= 500 : !(error instanceof SyntaxError);
      if (this.running && transient) {
        const delay = 250 * 2 ** Math.min(retries, 5);
        this.awaitingSnapshot.value = true;
        clearTimeout(this.recoveryTimer);
        this.connectionNotice.value = `Reconnecting… Activity may be out of date. Attempt ${retries + 1}.`;
        setTimeout(() => {
          if (this.running && !this.stop.signal.aborted) this.follow(retries + 1);
        }, delay);
        return;
      }
      clearTimeout(this.recoveryTimer);
      this.connectionNotice.value = "Live updates stopped. Reopen this tab to retry.";
      this.stopping.value = false;
      if (this.awaitingSnapshot.peek()) {
        // The previous GET can still say running when the event stream is already gone.
        if (error instanceof ApiProblem && error.status === 404) {
          try {
            await advanceConversation(this, this.id);
            if (this.stop.signal.aborted) return;
          } catch (recoveryError) {
            error = recoveryError;
          }
        }
        this.awaitingSnapshot.value = false;
        this.loadVerdict(0);
      }
      this.say(error);
    });
  }

  close(): void {
    this.stop.abort();
    this.awaitingSnapshot.value = false;
    if (this.progressFrame !== undefined) cancelFrame(this.progressFrame);
    clearTimeout(this.recoveryTimer);
    clearTimeout(this.verdictTimer);
  }

  /** Load the verdict again, soon: several events close together load it once. */
  loadVerdict(delayMs = 150): void {
    clearTimeout(this.verdictTimer);
    this.verdictTimer = setTimeout(() => {
      const mine = ++this.verdictAsked;
      api<VerdictView>(`${this.base}/verdict`, { signal: this.stop.signal }).then(
        // The same verdict again is left as it is: the Exchange and the footer are not redrawn for it.
        (view) => {
          if (mine === this.verdictAsked && JSON.stringify(view) !== JSON.stringify(this.verdict.peek())) this.verdict.value = view;
        },
        // The line is quiet: a verdict that cannot be loaded leaves the last one shown.
        () => {},
      );
    }, delayMs);
  }

  private say(error: unknown): void {
    this.problem.value = messageOf(error);
  }

  private openingSend?: LiveEntry;
  private showSent(mine: LiveEntry): void {
    this.endReply();
    if (this.awaitingSnapshot.peek()) this.openingSend = mine;
    this.add(mine);
    this.sent.value++;
  }

  private add(entry: LiveEntry): void {
    addedAt.set(entry, Date.now());
    this.entries.value = [...this.entries.value, entry];
    if (isCard(entry)) this.hasCards.value = true;
  }

  /** The whole log replaced (or cut): what it holds is read again. */
  private setEntries(entries: LiveEntry[]): void {
    this.entries.value = entries;
    this.hasCards.value = entries.some(isCard);
  }

  private remove(match: (entry: LiveEntry) => boolean): void {
    this.setEntries(this.entries.value.filter((entry) => !match(entry)));
  }

  private line(cls: string, text: string): void {
    this.add({ kind: "line", cls, text });
  }

  /** A reply begins with `text` drawn at once; `rest` follows a frame at a time. */
  private streamReply(text: string, rest = ""): void {
    this.reply = new StreamBuffer(signal(text), smooth);
    this.replyStreaming = signal(true);
    this.add({ kind: "reply", text: this.reply.target, streaming: this.replyStreaming, goalReview: this.run.value?.status === "running" && this.run.value.review });
    this.reply.push(rest);
  }

  /** The thinking streaming now, if any, drawn whole. */
  private flushThinking(): void {
    this.thinkingText?.flush();
  }

  private endReply(): void {
    if (this.replyStreaming) this.reply?.finish(this.replyStreaming);
    this.reply = undefined;
    this.replyStreaming = undefined;
  }

  private ask(prompt: Prompt): void {
    if (this.waiting.has(prompt.toolCallId)) return;
    const waiting = signal(true);
    this.waiting.set(prompt.toolCallId, waiting);
    this.asking.value = true;
    const { toolCallId, name, description, arguments: args, previous, proposal, worker } = prompt;
    // A `use_tool` call is asked about as the tool it calls (ticket 02): its arguments are already that tool's.
    // A `file` call (milestone 7B) as the tool its op names, so a write or an edit shows its diff.
    const asked = asOp(prompt.inner ?? name, args);
    // A worker's prompt (milestone ten, ticket 03) keeps its label.
    this.add({ kind: "prompt", prompt: { toolCallId, name: asked.name, description, arguments: asked.args, previous, proposal, ...(worker ? { worker } : {}) }, waiting });
  }

  /** A reached budget's question (milestone twelve, ticket 03): one waits at a time, held with the prompts for Enter. */
  private askBudget(question: BudgetQuestion): void {
    if (this.waiting.has(BUDGET_KEY)) return;
    const waiting = signal(true);
    this.waiting.set(BUDGET_KEY, waiting);
    this.budgetWaiting.value = true;
    this.budgetQuestionId = question.questionId;
    this.asking.value = true;
    this.add({ kind: "budget", question, waiting });
  }

  private offerChoices(failure: { reason: string; error?: string }): void {
    this.remove((entry) => entry.kind === "choices");
    this.add({ kind: "choices", reason: failure.reason, error: failure.error });
  }

  /** One event from the session's stream. */
  apply(event: LiveWireEvent): void {
    batch(() => this.applyNow(event));
  }

  private streamedPending = 0;
  private progressFrame: number | undefined;

  /**
   * Characters streamed for the response arriving now: the Working Line counts them until the core's figures come.
   * Counted as they come, published at most once a frame.
   */
  private streamed(characters: number): void {
    this.streamedPending += characters;
    this.progressFrame ??= nextFrame(this.publishStreamed);
  }

  private publishStreamed = (): void => {
    this.progressFrame = undefined;
    const characters = this.streamedPending;
    this.streamedPending = 0;
    const progress = this.progress.peek();
    if (characters && progress && this.busy.peek()) this.progress.value = { ...progress, streamed: progress.streamed + characters };
  };

  /** The core's own figures replace what was counted: nothing counted before them is added after. */
  private setProgress(progress: TurnProgress | undefined): void {
    if (this.progressFrame !== undefined) cancelFrame(this.progressFrame);
    this.progressFrame = undefined;
    this.streamedPending = 0;
    this.progress.value = progress;
  }

  /** The state `reduceLiveEvent` reads, as the signals hold it now. */
  private liveState(): LiveState {
    return {
      id: this.id,
      facts: this.facts.peek(),
      modelChoice: this.modelChoice.peek(),
      busy: this.busy.peek(),
      refreshing: this.refreshing.peek(),
      stopping: this.stopping.peek(),
      run: this.run.peek(),
      queue: this.queue.peek(),
      gate: this.gate.peek(),
      dialogs: this.dialogs.peek(),
      activeChecks: this.activeChecks.peek(),
      backgroundJobs: this.backgroundJobs.peek(),
      workers: this.workers.peek(),
      outputs: this.outputs.peek(),
      progress: this.progress.peek(),
      turnStartedAt: this.turnStartedAt,
      lastTurnMs: this.lastTurnMs.peek(),
      ended: this.ended.peek(),
      continuedIn: this.continuedIn.peek(),
      sent: this.sent.peek(),
      reports: this.reports.peek(),
    };
  }

  /** What changed in `next`, written back to the signals that hold it. */
  private commit(before: LiveState, next: LiveState): void {
    if (next.facts !== before.facts) this.facts.value = next.facts;
    if (next.modelChoice !== before.modelChoice) this.modelChoice.value = next.modelChoice;
    if (next.busy !== before.busy) this.busy.value = next.busy;
    if (next.refreshing !== before.refreshing) this.refreshing.value = next.refreshing;
    if (next.stopping !== before.stopping) this.stopping.value = next.stopping;
    if (next.run !== before.run) this.run.value = next.run;
    if (next.queue !== before.queue) this.queue.value = next.queue;
    if (next.gate !== before.gate) this.gate.value = next.gate;
    if (next.dialogs !== before.dialogs) this.dialogs.value = next.dialogs;
    if (next.activeChecks !== before.activeChecks) this.activeChecks.value = next.activeChecks;
    if (next.backgroundJobs !== before.backgroundJobs) this.backgroundJobs.value = next.backgroundJobs;
    if (next.workers !== before.workers) this.workers.value = next.workers;
    if (next.outputs !== before.outputs) this.outputs.value = next.outputs;
    if (next.progress !== before.progress) this.setProgress(next.progress);
    this.turnStartedAt = next.turnStartedAt;
    if (next.lastTurnMs !== before.lastTurnMs) this.lastTurnMs.value = next.lastTurnMs;
    if (next.ended !== before.ended) this.ended.value = next.ended;
    if (next.continuedIn !== before.continuedIn) this.continuedIn.value = next.continuedIn;
    if (next.sent !== before.sent) this.sent.value = next.sent;
    if (next.reports !== before.reports) this.reports.value = next.reports;
  }

  /** An effect an event asked for (`reduceLiveEvent`). */
  private effect(effect: LiveEffect): void {
    switch (effect.type) {
      case "add":
        return this.add(effect.entry);
      case "give_back":
        return this.giveBack(effect.items);
      case "toast":
        return this.toast(effect.toast);
      case "offer_choices":
        return this.offerChoices(effect.failure);
      case "remove_choices":
        return this.remove((entry) => entry.kind === "choices");
      case "handoff_ready":
        readyHandoff(effect.handoff).then(
          (ready) => (this.handoff.value = ready),
          (error) => this.say(error),
        );
        return;
      case "advance":
        void advanceConversation(this, effect.id).catch(error => this.say(error));
        return;
    }
  }

  private applyNow(event: LiveWireEvent): void {
    if (event.type === "commands_changed") {
      this.commandsLoad = Promise.resolve();
      this.commands.value = event.commands;
      return;
    }
    if (this.refreshing.peek() && (event.type === "text_delta" || event.type.startsWith("thinking_"))) return;
    if (!["text_delta", "queue_changed", "worker_activity", "worker_ended", "background_jobs"].includes(event.type) && !event.type.startsWith("thinking_")) {
      this.endReply();
      this.flushThinking();
    }
    if (event.type === "text_delta" || event.type === "thinking_delta") this.streamed(event.text.length);
    if (event.type === "tool_call") this.streamed(JSON.stringify(event.arguments ?? {}).length);
    if (event.type === "permission_decided") {
      const waiting = this.waiting.get(event.toolCallId);
      if (waiting) waiting.value = false;
      this.waiting.delete(event.toolCallId);
      this.asking.value = this.waiting.size > 0;
    }
    // The event's rules (state/live-events.ts): the state it leaves, then what it asks for, after
    // what only this page can do with it (below).
    const before = this.liveState();
    const { state, effects } = reduceLiveEvent(before, event, Date.now());
    this.commit(before, state);
    this.applyHere(event);
    for (const effect of effects) this.effect(effect);
    for (const hear of sessionEvents) hear(this, event, before, state);
  }

  /** What an event does here beside its rules: the streamed text, the prompts, the opening snapshot, the verdict's loads. */
  private applyHere(event: LiveWireEvent): void {
    switch (event.type) {
      case "stream_opened": {
        this.awaitingSnapshot.value = false;
        const mine = this.openingSend;
        this.openingSend = undefined;
        this.waiting.clear();
        this.asking.value = false;
        this.budgetWaiting.value = false;
        const items = visibleExchange(event.exchange, !!this.session.autoFrom, this.refreshing.peek());
        const held = event.session.budget?.session === this.id
          ? items.findLastIndex(item => item.kind === "warning" && item.warning === "budget_reached") : -1;
        this.thinking = undefined;
        this.thinkingText = undefined;
        const previous = this.entries.peek();
        const snapshot = held < 0 ? items : items.filter((_, i) => i !== held);
        const next = reconcileExchange(previous, snapshot);
        // An idle snapshot may predate just the local send. Keep it without replaying it.
        if (mine && !event.session.busy && previous.at(-1) === mine && next.length + 1 === previous.length &&
            next.every((entry, i) => entry === previous[i])) this.busy.value = true;
        else this.setEntries(next);
        if (event.replying && !this.refreshing.peek()) this.streamReply(event.replying);
        // Restore outstanding prompts.
        if (event.session.permission) this.ask(event.session.permission);
        if (event.session.budget) this.askBudget(event.session.budget);
        this.loadVerdict(0);
        return;
      }
      case "thinking_start":
        this.flushThinking();
        this.thinking = { kind: "thinking", text: signal(""), ms: signal(undefined), since: Date.now() };
        this.thinkingText = new StreamBuffer(this.thinking.text, smooth);
        return this.add(this.thinking);
      case "thinking_delta":
        this.thinkingText?.push(event.text);
        return;
      case "thinking_end": {
        // Its summary types out, then the row settles.
        const { thinking, thinkingText } = this;
        const typing = signal(true);
        typing.subscribe((on) => { if (!on && thinking) thinking.ms.value = event.ms; });
        if (thinkingText) thinkingText.finish(typing); else typing.value = false;
        this.thinking = this.thinkingText = undefined;
        return;
      }
      case "text_delta":
        if (!this.reply) {
          const n = smooth() ? revealLength(event.text) : event.text.length;
          this.streamReply(event.text.slice(0, n), event.text.slice(n));
        } else {
          this.reply.push(event.text);
        }
        return;
      case "permission_asked":
        return this.ask(event);
      case "budget_asked":
        return this.askBudget(event);
      case "budget_decided": {
        const waiting = this.waiting.get(BUDGET_KEY);
        if (waiting) waiting.value = false;
        this.waiting.delete(BUDGET_KEY);
        this.budgetWaiting.value = false;
        this.asking.value = this.waiting.size > 0;
        return;
      }
      // A changed file, a restore, a check's result or a moved HEAD arrives as `verdict_changed`,
      // pushed by the server: a tool result or a check needs no reload of its own.
      case "turn_started":
        return this.dropSuggestion();
      case "turn_ended":
        // A turn's end settles its claim.
        this.loadVerdict();
        // The core says the turn has ended just before it can take another request.
        if (event.ok && !event.interrupted) setTimeout(() => { if (!this.busy.peek()) void this.askSuggestion(); }, 300);
        return;
      case "browser_action":
        // Screenshots are visual evidence the server does not push for.
        this.loadVerdict();
        return;
      case "verdict_changed":
        this.loadVerdict(0);
        return;
      case "checks_ended":
        this.loadVerdict(0);
        return;
    }
  }

  async refreshSkills() {
    // Do not let an earlier command load overwrite the refreshed list.
    await this.commandsLoad;
    const result = await post(`${this.base}/commands/refresh-skills`, {});
    this.commands.value = result.commands;
    this.commandNotice.value = `Skills refreshed. Commands available: ${result.count}.`;
    for (const notice of result.notices) this.line("warning", notice);
  }

  loadCommands(): Promise<void> {
    if (this.commandsLoad) return this.commandsLoad;
    const pending = api(`${this.base}/commands`).then(
      (body) => { if (this.commandsLoad === pending) this.commands.value = body.commands; },
      (error) => {
        if (this.commandsLoad !== pending) return;
        this.commandsLoad = undefined;
        this.say(error);
      },
    );
    this.commandsLoad = pending;
    return pending;
  }

  /** Up to 50 paths in the session's folder matching `prefix`, for `@` completion (`GET /api/sessions/:id/files`). */
  async files(prefix: string, signal?: AbortSignal): Promise<string[]> {
    return (await api(`${this.base}/files?prefix=${encodeURIComponent(prefix)}`, { signal })).files;
  }

  /** Queued messages handed back: added to the composer's text, oldest first, after what is there. */
  private giveBack(items: QueuedMessage[]): void {
    if (items.length === 0) return;
    this.queue.value = [];
    const returned = items.flatMap(item => item.images ?? (item.image ? [item.image] : []));
    if (returned.length) this.draftImages.value = [...this.draftImages.peek(), ...returned].slice(0, MAX_CHAT_IMAGES);
    this.draft.value = [this.draft.value.trim(), ...items.map((item) => item.text)].filter(Boolean).join("\n\n");
  }

  /** A message or command sent: the newest in `history`, and any walk back through it ends. */
  private remember(text: string): void {
    this.history.value = [...this.history.value, text];
    this.historyAt.value = undefined;
  }

  /**
   * What Enter (or Send) does with the draft: a slash command the core offers
   * is run; `/word` naming none is refused and kept in the composer; anything
   * else is sent as a message. While a turn runs a message is queued for it
   * (ticket 05): a steer, or with `followUp` a follow-up; a
   * command waits unless it may run meanwhile (`/end`). With no turn running,
   * `followUp` changes nothing: the message is sent.
   */
  readonly submitting = signal(false);

  async attachImage(files: FileList): Promise<void> {
    if (this.readingImage.peek() || this.submitting.peek()) return;
    if (this.queue.peek().some(item => item.images?.length || item.image)) {
      this.problem.value = "Screenshots are already queued. Wait for delivery or remove them first.";
      return;
    }
    const picked = Array.from(files);
    if (picked.length === 0) return;
    const current = this.draftImages.peek();
    if (current.length + picked.length > MAX_CHAT_IMAGES) {
      this.problem.value = `Attach up to ${MAX_CHAT_IMAGES} PNG or JPEG screenshots.`;
      return;
    }
    for (const file of picked) {
      if (!CHAT_IMAGE_TYPES.some(type => type === file.type) || file.size > MAX_CHAT_IMAGE_BYTES) {
        this.problem.value = `Attach PNG or JPEG screenshots up to 5 MiB each (max ${MAX_CHAT_IMAGES}).`;
        return;
      }
    }
    this.readingImage.value = true;
    try {
      const added: ChatImage[] = [];
      for (const file of picked) {
        const encoded = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(file);
        });
        const image = { type: "image", mimeType: file.type, data: encoded.slice(encoded.indexOf(",") + 1) };
        if (!isChatImage(image)) throw new Error("One or more files are not valid PNG or JPEG screenshots.");
        added.push(image);
      }
      this.draftImages.value = [...current, ...added];
      this.problem.value = undefined;
    } catch (error) {
      this.say(error);
    } finally {
      this.readingImage.value = false;
    }
  }

  removeDraftImage(index: number): void {
    this.draftImages.value = this.draftImages.peek().filter((_, i) => i !== index);
  }

  async submit(followUp = false): Promise<void> {
    if (this.switching.peek()) { this.problem.value = "Message not sent. Send your draft after the model change finishes."; return; }
    if (this.submitting.peek() || this.stopping.peek() || this.readingImage.peek()) return;
    this.submitting.value = true;
    try {
      await this.submitOnce(followUp);
    } finally {
      this.submitting.value = false;
    }
  }

  private async submitOnce(followUp: boolean): Promise<void> {
    this.commandNotice.value = undefined;
    const picked = this.pick.peek();
    if (picked) return this.plan(picked);
    const text = this.draft.value.trim();
    if (this.draftImages.peek().length > 0) {
      if (this.busy.peek()) return this.enqueue(followUp ? "followUp" : "steer");
      // With attachments, the text is a caption, not a slash command.
      return this.send();
    }
    if (!text) return;
    const goal = this.start?.chatOnly ? undefined : goalRequest(text);
    if (goal !== undefined) {
      if (!goal || goal.length > 12000) {
        this.problem.value = "Enter a goal of 1–12,000 characters after the prefix.";
        return;
      }
      // The goal role arrives with the first stream snapshot.
      if (!this.modelChoice.peek() && this.awaitingSnapshot.peek()) {
        await this.waitWhile(this.awaitingSnapshot);
        if (!this.modelChoice.peek() || this.stop.signal.aborted || this.draft.peek().trim() !== text) return;
      }
      const current = this.run.peek();
      if (this.busy.peek() || (current && !["stopped", "complete"].includes(current.status))) {
        this.problem.value = "Finish or stop the current run first. To add work to it, remove the goal prefix and steer instead.";
        return;
      }
      const original = this.takeDraft();
      this.problem.value = undefined;
      try {
        const mapped = this.modelChoice.peek()?.roles?.some(role => role.role === "goal") ?? false;
        await post(this.base + "/run", { action: "start", plan: quickGoal(goal, mapped) });
        this.remember(text);
      } catch (error) {
        this.returnDraft(original);
        this.say(error);
      }
      return;
    }
    const typed = commandIn(text);
    if (typed) {
      await this.loadCommands();
      if (this.draft.peek().trim() !== text) return;
      const command = this.commands.value.find((c) => c.name === typed.name);
      if (!command) {
        const offered = this.commands.value.map((c) => `/${c.name}`).join(", ");
        this.problem.value = `/${typed.name} is not a command here${offered ? `; there are ${offered}` : ""}.`;
        return;
      }
      if (this.busy.value && !command.whileBusy) return;
      return this.runCommand(command, typed.argument);
    }
    if (this.busy.value) return this.enqueue(followUp ? "followUp" : "steer");
    return this.send(undefined, undefined, followUp ? undefined : answerableDecisionKey(this.run.peek()));
  }

  // Detach a submitted draft before the first network wait. The next
  // keystroke belongs to a new draft, even when its text happens to match.
  private takeDraft(): string {
    const original = this.draft.peek();
    this.draft.value = "";
    return original;
  }

  private returnDraft(original: string): void {
    const next = this.draft.peek();
    this.draft.value = next ? original + "\n\n" + next : original;
  }

  /** Steers jump on submission, not later delivery. A turn ending meanwhile falls back to Send. */
  async enqueue(kind: QueuedMessage["kind"]): Promise<void> {
    const text = this.draft.value.trim();
    const images = this.draftImages.peek();
    if (!text && images.length === 0) return;
    this.problem.value = undefined;
    const original = this.takeDraft();
    this.draftImages.value = [];
    try {
      await post(`${this.base}/queue`, { text, kind, ...(images.length ? { images } : {}), immediate: kind === "steer" });
      if (kind === "steer") this.sent.value++;
      if (text) this.remember(text);
    } catch (error) {
      // The turn stopped taking messages as it ended: the text goes as a message once it has.
      if (messageOf(error).startsWith("no turn is running")) {
        if (this.busy.value) await this.waitWhile(this.busy);
        return this.send(original, images);
      }
      if (images.length) this.draftImages.value = images;
      this.returnDraft(original);
      this.say(error);
    }
  }


  private waitWhile(flag: Signal<boolean>): Promise<void> {
    return new Promise((resolve) => {
      const stop = flag.subscribe((busy) => {
        if (busy) return;
        queueMicrotask(() => stop());
        resolve();
      });
    });
  }

  async steerQueued(id: string): Promise<void> {
    try {
      await post(`${this.base}/queue/${encodeURIComponent(id)}/steer`, {});
      this.sent.value++;
    } catch (error) {
      this.say(error);
    }
  }

  /** Change a queued message's text (`PUT .../queue/:id`). A message taken meanwhile is told as a problem. */
  async editQueued(id: string, text: string): Promise<void> {
    try {
      await api(`${this.base}/queue/${encodeURIComponent(id)}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) });
    } catch (error) {
      this.say(error);
    }
  }

  /** Take a queued message out (`DELETE .../queue/:id`). */
  async removeQueued(id: string): Promise<void> {
    try {
      await api(`${this.base}/queue/${encodeURIComponent(id)}`, { method: "DELETE" });
    } catch (error) {
      this.say(error);
    }
  }

  async runCommand(command: SlashCommand, argument?: string): Promise<void> {
    const original = this.takeDraft();
    const text = original.trim();
    // Show the typed command, not its expanded instructions.
    const mine: LiveEntry | undefined = command.sendsMessage ? { kind: "exchange", item: { kind: "user", text } } : undefined;
    batch(() => {
      this.problem.value = undefined;
      if (command.startsTurn) this.busy.value = true;
      if (mine) {
        this.showSent(mine);
      }
    });
    try {
      if (command.name === "refresh-skills" && !argument) await this.refreshSkills();
      else await post(`${this.base}/commands/${encodeURIComponent(command.name)}`, argument === undefined ? {} : { argument });
      this.remember(text);
    } catch (error) {
      batch(() => {
        this.returnDraft(original);
        if (mine) this.remove((entry) => entry === mine);
        if (command.startsTurn) this.busy.value = false;
        this.say(error);
      });
    }
  }

  /** Send the draft as what the run picked is about (ADR-0037): the model asks for the rest, then shows a plan. */
  private async plan(pick: PlanPick): Promise<void> {
    if (this.busy.peek()) { this.problem.value = `Set up ${pickLabel(pick)} once this reply ends.`; return; }
    if (this.draftImages.peek().length) { this.problem.value = `Remove the screenshot, or ${pickLabel(pick)}, to send this.`; return; }
    const original = this.takeDraft();
    const text = original.trim();
    const mine: LiveEntry = { kind: "exchange", item: { kind: "user", text: pickWords(pick, text), label: `you (${pickLabel(pick)})` } };
    batch(() => {
      this.pick.value = undefined;
      this.problem.value = undefined;
      this.busy.value = true;
      this.showSent(mine);
    });
    try {
      await post(`${this.base}/plan`, { ...pick, request: text });
      if (text) this.remember(text);
    } catch (error) {
      batch(() => {
        this.returnDraft(original);
        this.pick.value = pick;
        this.remove((entry) => entry === mine);
        this.busy.value = false;
        this.say(error);
      });
    }
  }

  /** Send `text` as a message, leaving what is typed or attached in the message box. */
  async askModel(text: string): Promise<void> {
    if (this.busy.peek() || this.submitting.peek()) return;
    const images = this.draftImages.peek();
    const sent = this.send(text, []);
    this.draftImages.value = images;
    await sent;
  }

  /** Send the draft. It is shown before it is sent, so the reply's first text lands after it. */
  private async send(original = this.takeDraft(), images = this.draftImages.peek(), answerGoal?: string): Promise<void> {
    const text = original.trim();
    if (!text && images.length === 0) return;
    const mine: LiveEntry = { kind: "exchange", item: { kind: "user", text, ...(images.length === 1 ? { image: images[0] } : {}), ...(images.length ? { images } : {}) } };
    batch(() => {
      this.draftImages.value = [];
      this.problem.value = undefined;
      this.busy.value = true;
      this.showSent(mine);
    });
    try {
      await post(`${this.base}/messages`, { text, answerGoal, ...(images.length ? { images } : {}) });
      if (text) this.remember(text);
    } catch (error) {
      batch(() => {
        this.returnDraft(original);
        this.draftImages.value = images;
        this.remove((entry) => entry === mine);
        this.busy.value = false;
        this.say(error);
      });
    }
  }

  /**
   * Answer a prompt. "always" also saves a rule (ticket 04): `prefix` is a shell rule's
   * prefix, the core's proposal when not given. Returns why the core refused, if it did.
   */
  async answer(toolCallId: string, answer: "allow" | "deny" | "always", prefix?: string, accepted?: () => void, desktopAnswer?: string): Promise<string | undefined> {
    try {
      await post(`${this.base}/permissions/${encodeURIComponent(toolCallId)}`, { answer, ...(prefix !== undefined ? { prefix } : {}), ...(desktopAnswer !== undefined ? { desktopAnswer } : {}) });
      accepted?.();
      return undefined;
    } catch (error) {
      // Decided meanwhile, from another page or by a press just before this one: there is nothing left to answer, and nothing wrong.
      if (messageOf(error).includes("has already been decided")) return undefined;
      this.say(error);
      return messageOf(error);
    }
  }

  /** Answer the budget's question: raise it by an amount, or stop. Returns why the core refused, if it did. */
  async answerBudget(answer: { raise: number } | "stop", accepted?: () => void): Promise<string | undefined> {
    try {
      // The question answered is named (#11), so an answer meant for one never goes to another.
      const named = this.budgetQuestionId !== undefined ? { questionId: this.budgetQuestionId } : {};
      await post(`${this.base}/budget`, answer === "stop" ? { answer: "stop", ...named } : { answer: "raise", by: answer.raise, ...named });
      accepted?.();
      return undefined;
    } catch (error) {
      // Answered meanwhile, from another page: nothing is left to answer.
      if (messageOf(error).includes("no budget question")) return undefined;
      this.say(error);
      return messageOf(error);
    }
  }

  private setWorker(worker: WorkerView): void {
    this.workers.value = new Map(this.workers.value).set(worker.workerId, worker);
  }

  /**
   * Cancel a running worker (milestone ten, ticket 05): it stops, keeps its worktree and record, and its report
   * says it was cancelled. Shown as cancelling until `worker_ended` comes. Returns why the core refused, if it did.
   */
  async cancelWorker(workerId: string): Promise<string | undefined> {
    const known = this.workers.value.get(workerId);
    try {
      await post(`${this.base}/workers/${encodeURIComponent(workerId)}/cancel`, {});
      const now = this.workers.value.get(workerId);
      if (now?.state === "running") this.setWorker({ ...now, state: "cancelling" });
      return undefined;
    } catch (error) {
      // Ended meanwhile: nothing left to cancel.
      if (known && known.state !== "running") return undefined;
      this.say(error);
      return messageOf(error);
    }
  }

  /** Answer an extension's dialog; undefined answers none (Cancel). Returns why the core refused, if it did. */
  async answerDialog(dialogId: string, answer: DialogAnswer): Promise<string | undefined> {
    try {
      await post(`${this.base}/dialogs/${encodeURIComponent(dialogId)}`, answer === undefined ? {} : { answer });
      return undefined;
    } catch (error) {
      return messageOf(error);
    }
  }

  /**
   * Answer the workflow gate (milestone thirteen, ticket 04), the developer's own press: `POST
   * /api/sessions/:id/workflow/gate`. Approved, the next stage's turn starts. Returns why the core refused, if it did.
   */
  async answerGate(stage: string, decision: "approve" | "reject"): Promise<string | undefined> {
    try {
      await post(`${this.base}/workflow/gate`, { stage, decision, revision: this.gate.peek()?.revision });
      return undefined;
    } catch (error) {
      this.say(error);
      return messageOf(error);
    }
  }

  /** Show a notification for a while: an error stays until clicked. */
  private toast(event: Omit<Toast, "id">): void {
    const toast: Toast = { id: nextToast++, by: event.by, message: event.message, level: event.level };
    this.toasts.value = [...this.toasts.value, toast];
    if (event.level !== "error") setTimeout(() => this.dismissToast(toast.id), TOAST_MS);
  }

  /** Take a notification away: clicked, or its time is up. */
  dismissToast(id: number): void {
    this.toasts.value = this.toasts.value.filter((toast) => toast.id !== id);
  }

  /**
   * Switch the model, thinking level or context window from the next message on (ADR-0018). The
   * change arrives on the stream as `model_changed`; returns why the core refused, if it did.
   */
  readonly switching = signal(false);
  async switchModel(change: ModelSwitch): Promise<string | undefined> {
    if (this.switching.peek()) return "Already choosing a model.";
    this.switching.value = true;
    try {
      const answer = await post(`${this.base}/model`, "auto" in change ? { ...change, draft: this.draft.peek() } : change);
      if (answer.session?.modelChoice) this.modelChoice.value = answer.session.modelChoice;
      return undefined;
    } catch (error) {
      this.say(error);
      return messageOf(error);
    } finally {
      this.switching.value = false;
    }
  }

  private interruptId = 0;
  readonly stopping = signal(false);
  async interrupt(): Promise<void> {
    if (this.stopping.peek()) return;
    const id = ++this.interruptId;
    this.stopping.value = true;
    try {
      const { outcome } = await post(`${this.base}/interrupt`, {});
      // An idle core will never send turn_ended. Only release this request's latch.
      if (id === this.interruptId && outcome === "idle" && this.stopping.peek()) {
        this.stopping.value = false;
        if (!this.submitting.peek() && this.run.peek()?.status !== "running") this.busy.value = false;
      }
    } catch (error) {
      if (id !== this.interruptId || !this.stopping.peek()) return;
      this.stopping.value = false;
      this.say(error);
    }
  }

  async handOff(live = false): Promise<void> {
    const busy = this.busy.value;
    this.problem.value = undefined;
    this.busy.value = true;
    try {
      await post(`${this.base}/handoff${live ? "/live" : ""}`, {});
    } catch (error) {
      this.busy.value = busy;
      this.say(error);
    }
  }

  /** Run the project's checks (milestone nine), as /verify does; the results arrive on the stream. */
  async verify(): Promise<void> {
    this.problem.value = undefined;
    this.busy.value = true;
    try {
      await post(`${this.base}/verify`, {});
    } catch (error) {
      this.busy.value = false;
      this.say(error);
    }
  }

  async end(): Promise<void> {
    try {
      await post(`${this.base}/end`, {});
    } catch (error) {
      this.say(error);
    }
  }

  /** After a drafting failure: retry drafting, or build the Handoff by fixed rules. Either answer arrives on the stream. */
  async chooseDrafting(choice: "retry" | "rules"): Promise<void> {
    this.problem.value = undefined;
    try {
      await post(choice === "retry" ? handoffPath(this.id) : `${handoffPath(this.id)}/rules`, {});
      this.remove((entry) => entry.kind === "choices");
    } catch (error) {
      this.say(error);
    }
  }
}

/**
 * The sessions open in the page, by id, in the order their tabs show: the
 * open sessions are the tabs. A session is opened as its tab is first shown
 * (`openSession`) and closed with its tab (`closeTab`); in between, its
 * stream stays connected whichever view is shown.
 */
export const openSessions = signal<ReadonlyMap<string, LiveSession>>(new Map());

/**
 * Open a session: the one already open, else its record fetched and, while
 * this core runs it, its event stream followed until `closeSession`.
 */
export async function openSession(id: string): Promise<LiveSession> {
  const open = openSessions.value.get(id);
  if (open) return recoverDraft(open);
  const body = await api<SessionDetail>(`/api/sessions/${encodeURIComponent(id)}`);
  // Opened by another caller while this one fetched.
  const raced = openSessions.value.get(id);
  if (raced) return raced;
  const session = new LiveSession(id, body);
  openSessions.value = new Map(openSessions.value).set(id, session);
  if (session.session.status === "running") session.follow();
  else session.loadVerdict(0);
  return recoverDraft(session);
}

/** Replace the tab in place, including when another conversation is foregrounded. */
async function advanceConversation(source: LiveSession, id: string) {
  let body = await api<SessionDetail>(`/api/sessions/${encodeURIComponent(id)}`);
  // A slow desktop can miss an entire session before it subscribes. Only
  // cross verified automatic links, never a manually chosen continuation.
  const seen = new Set([source.id, id]);
  while (body.session.endReason === "handoff") {
    const { handoff } = await api<{ handoff: { startedSessionId: string | null } | null }>(`/api/sessions/${encodeURIComponent(id)}/handoff`);
    const child = handoff?.startedSessionId;
    if (!child || seen.has(child)) break;
    const later = await api<SessionDetail>(`/api/sessions/${encodeURIComponent(child)}`);
    if (later.session.autoFrom !== id) break;
    seen.add(child);
    id = child;
    body = later;
  }
  const tabs = openSessions.peek();
  if (id === source.id || tabs.get(source.id) !== source) return;
  const existing = tabs.get(id);
  const next = existing ?? new LiveSession(id, body);
  batch(() => {
    source.continuedIn.value = { id, auto: true };
    recoverDraft(next);
    if (!next.draftImages.peek().length) next.draftImages.value = source.draftImages.peek();
    next.history.value = [...source.history.peek(), ...next.history.peek()];
    const replaced = new Map<string, LiveSession>();
    for (const [key, session] of tabs) {
      if (key === source.id) replaced.set(id, next);
      else if (key !== id) replaced.set(key, session);
    }
    source.close();
    openSessions.value = replaced;
    if (!existing && next.running) next.follow();
    const current = route.peek().route;
    if (current.view === "live" && current.id === source.id) go({ view: "live", id });
  });
}

/** Only an automatic Handoff carries unsent text. Never overwrite a draft in the destination. */
/** First messages whose session could not be opened yet, by session id: each waits for its composer. */
const unsentFirst = new Map<string, string>();
export function keepFirstMessage(id: string, text: string): void {
  unsentFirst.set(id, text);
}

function recoverDraft(session: LiveSession): LiveSession {
  const first = unsentFirst.get(session.id);
  if (first !== undefined) {
    unsentFirst.delete(session.id);
    if (!session.draft.peek()) session.draft.value = first;
  }
  if (session.running && !session.draft.peek()) {
    for (const source of openSessions.peek().values()) {
      const next = source.continuedIn.peek();
      if (!next?.auto || next.id !== session.id || !source.draft.peek()) continue;
      session.draft.value = source.draft.peek();
      source.draft.value = "";
      break;
    }
  }
  return session;
}

/** Close a session: its stream disconnects and it leaves the open sessions. */
export function closeSession(session: LiveSession): void {
  session.close();
  if (openSessions.value.get(session.id) !== session) return;
  const rest = new Map(openSessions.value);
  rest.delete(session.id);
  openSessions.value = rest;
}

/**
 * Close a session's tab. When it was the tab shown, the tab beside it is
 * shown instead, or the session list when it was the last.
 */
export function closeTab(id: string): void {
  const ids = [...openSessions.value.keys()];
  const session = openSessions.value.get(id);
  if (session) closeSession(session);
  const current = route.value.route;
  if (current.view !== "live" || current.id !== id) return;
  const at = ids.indexOf(id);
  const next = ids[at + 1] ?? ids[at - 1];
  go(next && next !== id ? { view: "live", id: next } : { view: "sessions" });
}

/**
 * Continue an ended session (`POST /api/sessions/:id/continue`, ticket 06)
 * and show it in its tab: a tab already open on it is reopened in place, its
 * stream connected again, and keeps its place among the tabs. Throws with the
 * core's refusal (a session that ended in a Handoff goes on through its
 * Handoff instead).
 */
export async function continueSession(id: string): Promise<void> {
  const base = `/api/sessions/${encodeURIComponent(id)}`;
  await post(`${base}/continue`, {});
  const fresh = new LiveSession(id, await api<SessionDetail>(base));
  const old = openSessions.value.get(id);
  const next = new Map<string, LiveSession>();
  for (const [key, session] of openSessions.value) next.set(key, key === id ? fresh : session);
  next.set(id, fresh);
  if (old) {
    fresh.draft.value = old.draft.peek();
    old.close();
  }
  openSessions.value = next;
  if (fresh.session.status === "running") fresh.follow();
  go({ view: "live", id });
}
