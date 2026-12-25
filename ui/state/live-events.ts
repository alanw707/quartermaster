/**
 * What a live session's event does to its state, apart from the page: a pure
 * `reduceLiveEvent(state, event)` that returns the session's next state and the
 * effects the event asks for (entries to add, messages to hand back, a toast),
 * so the event-to-state rules can be read and tested without a browser.
 * `LiveSession` (sessions.ts) holds the state in signals, writes back what
 * changed, and runs the effects; what needs the page or the network itself (the
 * streamed text, permission prompts, the verdict's loads, the opening snapshot's
 * exchange) stays there.
 */
import { teamUpdate } from "../../src/studio.ts";
import type { LiveWireEvent } from "../../src/serve/live-api.ts";
import type { CheckActivity } from "../../src/checks/activity.ts";
import type { JobStatus } from "../../src/tools/job.ts";
import { shownCall } from "../format.ts";
import { endStatus, NO_HANDOFF } from "./session-words.ts";
import type { TurnProgress, TurnTokens } from "./working-line.ts";
import type { QueuedMessage } from "../../src/queue.ts";
import type { Money } from "../format.ts";

/**
 * A worker a `delegate` call started (milestone ten, tickets 03 and 05), as its card lists it: running, cancelling,
 * or how it ended. Cancel is offered while it runs.
 */
export type WorkerView = {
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

/** An extension's dialog waiting for its answer (components/dialog.tsx `AskedDialog`). */
type AskedDialog = { dialogId: string; by: string; kind: "confirm" | "select" | "input"; title: string; message?: string; options?: string[]; placeholder?: string };
/** A notification to show (components/dialog.tsx `Toast`, before it has an id). */
type Toast = { by: string; message: string; level: "info" | "warning" | "error" };
/** A workflow gate waiting for the developer (components/workflow-gate.tsx `GateView`). */
type GateView = { revision?: number; name: string; stage: string; index: number; of?: number; next?: string; checks?: { name: string; outcome: string }[] };

/** The entries an event adds to the log (sessions.ts `LiveEntry`): a recorded item, a tool call's card, a line. */
export type AddedEntry =
  | { kind: "exchange"; item: any }
  | { kind: "tool"; toolCallId: string; name: string; arguments: unknown; skillName?: string; previous?: null | { text: string } | { omitted: "too_large"; chars?: number; bytes?: number } }
  | { kind: "line"; cls: string; text: string; usage?: { tokens: TurnTokens; cost?: Money | "unknown" } };

/** The part of a live session's state its events change, as plain values. */
export type LiveState = {
  /** The session's id: a budget reached in another session is told differently. */
  readonly id: string;
  /** The record's facts (provider, model, cwd, status, brief), the model kept up to date as it switches. */
  facts: any;
  modelChoice: ModelChoice | undefined;
  busy: boolean;
  refreshing: boolean;
  stopping: boolean;
  run: import("../../src/studio.ts").Progress | undefined;
  queue: QueuedMessage[];
  gate: GateView | undefined;
  dialogs: AskedDialog[];
  activeChecks: CheckActivity | undefined;
  backgroundJobs: JobStatus[];
  workers: ReadonlyMap<string, WorkerView>;
  outputs: ReadonlyMap<string, string>;
  progress: TurnProgress | undefined;
  turnStartedAt: number | undefined;
  lastTurnMs: number | undefined;
  ended: string | undefined;
  continuedIn: { id: string; auto: boolean } | undefined;
  /** Counts of what moved the view (`sent`) and of worker reports received (`reports`). */
  sent: number;
  reports: number;
};

/** What an event asks the session to do besides changing its state. */
export type LiveEffect =
  /** Add an entry at the end of the log. */
  | { type: "add"; entry: AddedEntry }
  /** Hand queued messages back to the composer. */
  | { type: "give_back"; items: QueuedMessage[] }
  /** Show an extension's notification. */
  | { type: "toast"; toast: Toast }
  /** Offer the drafting failure's choices (replacing any offered before). */
  | { type: "offer_choices"; failure: { reason: string; error?: string } }
  | { type: "remove_choices" }
  /** The Handoff is ready: read it for its panel. */
  | { type: "handoff_ready"; handoff: Extract<LiveWireEvent, { type: "handoff_ready" }>["handoff"] }
  /** The session continued in another, automatically: follow it there. */
  | { type: "advance"; id: string };

/** The line `qm run` prints for a streamed event (its `cli` text), without the blank lines around it. */
export const cliLine = (event: { cli: { out: string; err: string } }) => (event.cli.out + event.cli.err).trim();

/** A streamed `model_changed` as the exchange words it: the command line's line without its `qm: ` and full stop (ADR-0018). */
const switchedLine = (event: { cli: { out: string; err: string } }) => {
  const line = cliLine(event);
  return (line.startsWith("qm: ") ? line.slice(4) : line).replace(/\.$/, "");
};

const ZERO: TurnTokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

/**
 * The state after `event`, and the effects it asks for, in order. `state` is not changed; what the
 * event leaves alone is the same object. `now` is the time the event arrived (for a turn's timing).
 */
export function reduceLiveEvent(state: LiveState, event: LiveWireEvent, now: number): { state: LiveState; effects: LiveEffect[] } {
  const next: LiveState = { ...state };
  const effects: LiveEffect[] = [];
  const add = (entry: AddedEntry) => effects.push({ type: "add", entry });
  const line = (cls: string, text: string) => add({ kind: "line", cls, text });
  const setWorker = (worker: WorkerView) => {
    next.workers = new Map(next.workers).set(worker.workerId, worker);
  };
  switch (event.type) {
    case "desktop_progress": {
      const item = teamUpdate(event.progress);
      if (item && event.progress.call !== state.run?.call) {
        add({ kind: "exchange", item });
        next.reports++;
      }
      next.run = event.progress;
      next.busy = event.busy ?? (event.progress.status === "running");
      if (!next.busy) next.stopping = false;
      break;
    }
    case "stream_opened": {
      next.run = event.session.desktopRun;
      next.refreshing = event.session.pendingHandoff?.state === "drafting" && !!event.session.pendingHandoff.automatic;
      // A drafting failure still waiting for the developer's choice.
      if (event.session.pendingHandoff?.state === "failed") effects.push({ type: "offer_choices", failure: event.session.pendingHandoff });
      // A workflow gate pending as the page opened (milestone thirteen), a Handoff's carried one included.
      next.gate = event.session.gate;
      // Dialogs asked before this page opened still wait for their answers.
      next.dialogs = event.session.dialogs ?? [];
      next.turnStartedAt = event.session.turnStartedAt;
      next.busy = event.session.busy;
      if (!event.session.busy) next.stopping = false;
      next.queue = event.session.queue ?? [];
      if (event.session.modelChoice) next.modelChoice = event.session.modelChoice;
      next.activeChecks = event.session.activeChecks;
      next.backgroundJobs = event.session.backgroundJobs ?? [];
      // Workers running as the page opened (milestone ten), each still cancellable; those that ended stay as they ended.
      next.workers = new Map([...state.workers].filter(([, w]) => w.state !== "running" && w.state !== "cancelling"));
      for (const worker of event.session.workers ?? []) setWorker({ ...worker, state: worker.cancelling ? "cancelling" : "running" });
      break;
    }
    case "model_changed": {
      // ADR-0018: the header, the tab and the menu follow; the exchange says so, as the record does.
      const { provider, model, wire, thinking, thinkingLevels, contextWindows } = event;
      const contextLimit = event.contextLimit ?? null;
      next.facts = { ...state.facts, provider, model };
      // The roles and pin are the session's settings, fixed at its start: kept. The role follows the reason.
      const kept = state.modelChoice;
      const reason = event.reason as { kind?: string; role?: string; objective?: ModelChoice["auto"] } | undefined;
      const role = reason?.kind === "role" || reason?.kind === "fallback" ? reason.role : undefined;
      next.modelChoice = {
        provider, model, wire, thinking, contextLimit, thinkingLevels, contextWindows,
        ...(role !== undefined ? { role } : {}),
        ...(kept?.roles ? { roles: kept.roles } : {}),
        ...(kept?.auto !== undefined ? { auto: reason?.kind === "auto" ? reason.objective ?? null : null } : {}),
        ...(kept?.pin !== undefined ? { pin: kept.pin } : {}),
      };
      add({ kind: "exchange", item: { kind: "model_changed", text: switchedLine(event), provider, model, thinking, contextLimit, ...(event.reason ? { reason: event.reason } : {}) } });
      break;
    }
    case "tool_call": {
      // A `use_tool` call's card shows the tool it calls (ticket 02).
      const { name, args } = shownCall(event);
      add({ kind: "tool", toolCallId: event.toolCallId, name, arguments: args, skillName: event.skillName, previous: event.previous });
      break;
    }
    // Milestone twelve, ticket 03: a budget reached, its question's answer, and a turn stopped by it.
    case "budget_decided":
      line("meta budget", cliLine(event));
      break;
    case "budget_reached":
      if (event.session === state.id && !event.blocked && !state.facts.brief) break;
      line("meta budget", cliLine(event));
      break;
    case "budget_stopped":
      line("meta budget", cliLine(event));
      break;
    case "background_jobs":
      next.backgroundJobs = event.jobs;
      break;
    case "worker_activity": {
      const known = state.workers.get(event.workerId);
      if (known) setWorker({ ...known, activity: event.activity });
      break;
    }
    case "worker_started": {
      const { toolCallId, job, workerId, provider, model, access, worktree } = event;
      setWorker({ toolCallId, job, workerId, provider, model, access, ...(worktree ? { worktree } : {}), state: "running" });
      break;
    }
    case "worker_ended": {
      const known = state.workers.get(event.workerId);
      if (known) setWorker({ ...known, state: event.outcome });
      break;
    }
    case "tool_output":
      next.outputs = new Map(state.outputs).set(event.toolCallId, event.text);
      break;
    case "tool_result":
      if (event.name === "delegate") next.reports++;
      // The call's output so far is replaced by its result, shown in its card.
      if (state.outputs.has(event.toolCallId)) {
        const left = new Map(state.outputs);
        left.delete(event.toolCallId);
        next.outputs = left;
      }
      add({ kind: "exchange", item: { ...event, kind: "tool_result", ...(event.inner ? { name: event.inner } : {}) } });
      break;
    case "permission_decided":
      // A read-only tool's decision (ticket 04) says nothing the card does not; yolo's, nothing the head does not (live#10).
      if (event.how === "read_only" || event.how === "yolo") break;
      // Denied for want of an answer, the command line's words; the developer's own answer, the page's.
      line("meta", (cliLine(event) || `${event.inner ?? event.name}: ${event.decision} (by ${event.by})`).replace("(by user)", "(by you)"));
      break;
    case "retry":
      line("meta", cliLine(event));
      break;
    case "usage_progress":
      next.progress = { turn: event.turn, context: event.context, streamed: 0 };
      break;
    case "turn_usage":
      // The turn's own account wins over what was counted as it ran.
      next.progress = { turn: event.usage.tokens, context: event.usage.context, streamed: 0 };
      add({ kind: "line", cls: "meta usage", text: cliLine(event), usage: { tokens: event.usage.tokens, ...(event.usage.cost ? { cost: event.usage.cost } : event.usage.requests > 0 ? { cost: "unknown" as const } : {}) } });
      break;
    case "warning":
      line("warning", cliLine(event));
      break;
    case "interrupted":
      // Stop hands the queue back: its messages return to the composer, so nothing typed is lost.
      effects.push({ type: "give_back", items: event.queue ?? [] });
      line("warning", "qm: the turn was interrupted.");
      break;
    case "queue_changed":
      next.queue = event.items;
      break;
    case "message_delivered":
      if (event.by === "worker reports") {
        next.reports++;
        line("meta", "Worker reports received");
        break;
      }
      // The developer's follow-up starts a turn of its own and moves the view to it, as Send does; a steer joins the running turn.
      if (!event.by && event.delivery !== "steer") next.sent++;
      // An extension's message (ticket 03) is labelled with its name, as the record's exchange labels it.
      add({
        kind: "exchange",
        item: { kind: "user", text: event.text, image: event.image, images: event.images, delivery: event.delivery, ...(event.by ? { by: event.by, label: `${event.by} (extension, ${{ steer: "steer", followUp: "follow-up", nextTurn: "next turn" }[event.delivery as "steer" | "followUp" | "nextTurn"]})` } : {}) },
      });
      break;
    // Shown once, in the turn it goes with (`message_delivered`).
    case "message_waiting":
      break;
    case "input_handled":
      line("meta", cliLine(event));
      break;
    case "failure":
      line("failure", cliLine(event));
      break;
    case "head_moved":
      // Ticket 04: told at the turn's start, as the record's quiet line.
      add({ kind: "exchange", item: { kind: "head_moved", text: event.text, from: event.from, to: event.to, commits: event.commits } });
      break;
    case "turn_started":
      // A turn started from another page, the command line or an extension is shown as running here too.
      next.busy = true;
      next.turnStartedAt = now;
      next.progress = { turn: ZERO, context: state.progress?.context, streamed: 0 };
      break;
    case "turn_ended":
      next.stopping = false;
      next.busy = state.refreshing || state.run?.status === "running";
      if (state.turnStartedAt !== undefined) next.lastTurnMs = now - state.turnStartedAt;
      next.turnStartedAt = undefined;
      // Messages a failed turn never took come back too.
      if (event.returned) effects.push({ type: "give_back", items: event.returned });
      break;
    case "handoff_returned":
      effects.push({ type: "give_back", items: event.queue });
      break;
    case "handoff_drafting":
      next.busy = true;
      if (event.automatic) {
        next.refreshing = true;
        break;
      }
      if (event.trigger) line("meta", `${event.trigger}: drafting a Handoff.`);
      // The drafting message, Quartermaster's and not the developer's.
      add({ kind: "exchange", item: { kind: "user", text: event.text, requestedBy: "quartermaster", label: event.label } });
      break;
    case "handoff_not_drafted":
      next.refreshing = false;
      next.busy = false;
      if (event.reason === "interrupted") line("warning", `no Handoff was drafted (${NO_HANDOFF.interrupted}); the session carries on.`);
      else effects.push({ type: "offer_choices", failure: event });
      break;
    case "handoff_ready":
      effects.push({ type: "remove_choices" });
      if (!state.refreshing) line(
        "meta",
        event.handoff.drafted === "rules"
          ? `Handoff built by fixed rules from the record${event.contextLimit ? " (the drafting request failed at the context limit)" : ""}.`
          : "Handoff drafted.",
      );
      effects.push({ type: "handoff_ready", handoff: event.handoff });
      break;
    case "handoff_started":
      next.continuedIn = { id: event.startedSessionId, auto: true };
      effects.push({ type: "advance", id: event.startedSessionId });
      break;
    case "auto_continue_stopped":
      // Beside the Handoff's panel, which waits for the developer.
      line("warning", event.text);
      break;
    case "dialog_asked": {
      const { type: _type, cli: _cli, ...dialog } = event;
      next.dialogs = [...state.dialogs.filter((d) => d.dialogId !== dialog.dialogId), dialog];
      break;
    }
    case "dialog_answered": {
      next.dialogs = state.dialogs.filter((d) => d.dialogId !== event.dialogId);
      const { type: _type, cli: _cli, dialogId: _id, kind, ...rest } = event;
      add({ kind: "exchange", item: { kind: "dialog", dialog: kind, ...rest } });
      break;
    }
    case "notified":
      effects.push({ type: "toast", toast: { by: event.by, message: event.message, level: event.level } });
      add({ kind: "exchange", item: { kind: "dialog", dialog: "notify", by: event.by, title: event.message, level: event.level } });
      break;
    case "checks_started":
      next.activeChecks = event.activeChecks;
      // Milestone nine: the checks run between turns; the session is busy meanwhile, as in a turn.
      next.busy = true;
      line("meta checks", cliLine(event));
      break;
    case "browser_action":
      if (event.screenshot || event.console || event.refused) add({ kind: "exchange", item: { ...event, kind: "browser_action", sessionId: state.id } });
      break;
    case "worktree_setup":
      // A new worktree's setup (`worktrees.setup`), before its baseline: a quiet line, a warning when it failed.
      line(event.ok ? "meta checks" : "warning checks", cliLine(event).replace(/^qm: /, ""));
      break;
    case "check_run": {
      next.activeChecks = event.activeChecks;
      const { type: _type, cli: _cli, ...run } = event;
      add({
        kind: "exchange",
        item: {
          kind: "check_run",
          text: cliLine(event).replace(/^qm: /, ""),
          name: run.name,
          command: run.command,
          passed: run.exitCode === 0 && !run.timedOut && !run.missing && run.skipped === undefined,
          ...(run.baseline ? { baseline: true } : {}),
          ...(run.tail ? { tail: run.tail } : {}),
          ...(run.outputRef ? { outputRef: run.outputRef } : {}),
        },
      });
      break;
    }
    case "checks_ended":
      next.activeChecks = undefined;
      // Only standalone Verify finishes here. Baseline and automatic checks belong to the turn.
      if (!event.withinTurn) {
        next.stopping = false;
        next.busy = state.run?.status === "running";
      }
      if (event.checks.length > 0) line(event.verified ? "meta checks" : "warning checks", cliLine(event).replace(/^qm: /, ""));
      break;
    case "workflow_stage": {
      // Milestone thirteen: a stage waiting at its gate asks the developer; any other move answers or passes it.
      const { name, stage, index, status, checks, approval } = event;
      if (approval === "pending") next.gate = { name, stage, index, ...(event.revision ? { revision: event.revision } : {}), ...(checks ? { checks } : {}) };
      else if (status !== "claimed" && state.gate?.name === name) next.gate = undefined;
      add({ kind: "exchange", item: { kind: "workflow", text: cliLine(event).replace(/^qm: /, "").replace(/\.$/, ""), name, stage, status, ...(approval === "pending" ? { gate: "pending" } : {}) } });
      break;
    }
    case "workflow_gate":
      next.gate = undefined;
      add({ kind: "exchange", item: { kind: "workflow", text: cliLine(event).replace(/^qm: /, "").replace(/\.$/, ""), name: event.name, stage: event.stage, decision: event.decision } });
      break;
    case "session_ended":
      next.activeChecks = undefined;
      next.stopping = false;
      next.refreshing = false;
      next.dialogs = [];
      next.gate = undefined;
      next.ended = event.reason;
      line("meta ended", `Session ${endStatus(event.reason)}`);
      break;
  }
  return { state: next, effects };
}
