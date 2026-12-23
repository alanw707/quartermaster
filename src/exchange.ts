import { recordedPlans, runOf, teamUpdate, type Progress } from "./studio.ts";
import { pickLabel, type PlanPick } from "./plan-draft.ts";
import { sessionOf, storedOf } from "./run-record.ts";
import type { Tokens, TurnUsage } from "./cost.ts";
import { readReason, type SwitchReason } from "./model-roles.ts";
import { isHandoffRequest, type SessionEvent } from "./record.ts";
import { backgroundJobOf, type BackgroundJob } from "./job-display.ts";
import { textOf } from "./message-text.ts";
import { isChatImage, type ChatImage } from "./chat-image.ts";
import { costRow } from "./sessions.ts";
import type { PreviousContent } from "./tools/previous.ts";
import { isQueueKind, type QueueKind } from "./queue.ts";
import type { DialogKind, NotifyLevel } from "./dialogs.ts";
import { switchedText } from "./model-switch.ts";
import { budgetAmount, type BudgetScope } from "./budgets.ts";
import { headMovedText } from "./checkpoints/head.ts";
import { checkRunWords, isCheckRun } from "./checks/events.ts";
import { setupWords, type WorktreeSetupRun } from "./worktree-setup.ts";
import { checksNoticeText, checksReportedWords, reportedOf } from "./checks/notice.ts";
import { gateWords, stageWords, type GateFields, type StageFields } from "./workflows/state.ts";

/**
 * A session's exchange (GLOSSARY) as the app shows it: what was said and done, in
 * record order. A pure function of the record's events (ADR-0003); requests,
 * blocks and other bookkeeping events are left out.
 */
export type ExchangeItem = { time: string } & (
  /**
   * A user message. One Quartermaster wrote in the developer's place (the
   * Handoff drafting instruction) carries `requestedBy` and the `label` to show
   * in place of the developer's name. `delivery`: a queued steer or follow-up, as the loop took it (milestone five, ticket 05).
   */
  | {
      kind: "user";
      text: string;
      image?: ChatImage;
      images?: ChatImage[];
      requestedBy?: "quartermaster";
      label?: string;
      delivery?: QueueKind | "nextTurn";
      /** Who put the message there, when the developer did not type it (ticket 03): an extension's name, or `memory` (a recall note). `label` names it. */
      by?: string;
      /** What the developer typed, when an extension's `input` handler changed it (`changedBy`) or a skill was run (ticket 06). `text` is what was sent. */
      typed?: string;
      changedBy?: string[];
      /** Whose words these are (ticket 11), for every user message: see `MessageSource`. */
      source: MessageSource;
    }
  /**
   * A reply's thinking (ADR-0017), before its `reply`: the readable summary, empty when the provider sent it
   * encrypted; `ms`, how long it took, when the record has it.
   */
  | { kind: "thinking"; text: string; ms?: number }
  /** A model reply's text. Tool calls it made follow as `tool_call` items. */
  | NonNullable<ReturnType<typeof teamUpdate>>
  | { kind: "reply"; text: string; stopReason?: string; errorMessage?: string }
  /** `previous`: for `write`, what the file held before (tools/previous.ts), when the record has it. `inner`: for `use_tool`, the tool it calls (ticket 02). */
  | { kind: "tool_call"; toolCallId: string; name: string; inner?: string; arguments: unknown; skillName?: string; previous?: PreviousContent }
  /** `how` (ticket 04) is absent from records made before it; `rules`/`saved` as `PermissionDecision` has them. */
  /** `how: "extension"` (ticket 03): an extension's `tool_call` handler blocked the call; `by` names it and `reason` is what the model was told. */
  | { kind: "permission"; toolCallId: string; name: string; inner?: string; decision: string; by: string; how?: string; reason?: string; rules?: unknown; saved?: unknown }
  /** `changedBy` (ticket 03): the extensions whose `tool_result` handlers changed the result; `text` is what was sent. */
  | { kind: "tool_result"; toolCallId: string; name: string; inner?: string; text: string; isError: boolean; changedBy?: string[]; backgroundJob?: BackgroundJob }
  | { kind: "interrupt"; turn: number; during?: string; toolCallId?: string }
  /** `warning` is the warning's own kind, e.g. `turn_cost`, `context_share`, `no_cache`. */
  | ({ kind: "browser_action"; sessionId: string } & import("./browser/tool.ts").BrowserActionFields)
  | { kind: "warning"; warning?: string; turn?: number; text: string }
  | { kind: "turn_usage"; turn: number; tokens: Tokens; costText: string; context?: TurnUsage["context"] }
  | { kind: "session_end"; reason: string }
  /**
   * An extension's dialog (milestone five, ticket 04): `dialog` is its kind, `by` the extension. `answer`
   * is absent when none was given; `ended` when the session's end answered it. A `notify` has `level` and no answer.
   */
  | {
      kind: "dialog";
      by: string;
      dialog: DialogKind | "notify";
      title: string;
      message?: string;
      options?: string[];
      placeholder?: string;
      level?: NotifyLevel;
      answer?: boolean | string;
      ended?: true;
    }
  /** The session was continued after the `session_end` before it (`session_resumed`, ticket 06): the break. */
  | { kind: "continued"; label: string }
  /** A tool source's tools joined the lookup when a search listed them (`lookup_added`, ticket 08): an MCP server's, by name. */
  | { kind: "lookup_added"; source: string; tools: string[] }
  /** The session switched model, thinking level or context window (`model_changed`, ADR-0018), from the next request on; `text` says to what. */
  | { kind: "model_changed"; text: string; provider: string; model: string; thinking?: string; contextLimit?: { tokens: number; source: string }; reason?: SwitchReason }
  /**
   * HEAD moved since the model was last told (`head_moved`, milestone eight ticket 04): `text` is the notice it was sent,
   * which stands for the `user_message` that carried it (that message is not an item of its own).
   */
  | { kind: "head_moved"; text: string; from: string; to: string; commits: { sha: string; subject: string }[] }
  /**
   * A check's result (`check_run`, milestone nine): `text` in the command line's words, with the end of its output.
   * The whole output is in the session's Output Store under `outputRef`.
   */
  /**
   * The checks' results told to the model (`checks_reported`, milestone nine ticket 03): `text` is one quiet line,
   * `notice` the notice it was sent, which stands for the `user_message` that carried it (not an item of its own).
   */
  | { kind: "checks_reported"; text: string; notice: string; verified: boolean }
  /**
   * A workflow's stage moved or a gate was answered (`workflow_stage`, `workflow_gate`; milestone thirteen): one quiet
   * line. `gate: "pending"` while a stage waits for the developer's approval; `decision` for the developer's answer.
   */
  | { kind: "workflow"; text: string; name: string; stage: string; status?: string; gate?: "pending"; decision?: string }
  | {
      kind: "check_run";
      text: string;
      name: string;
      command: string;
      passed: boolean;
      baseline?: true;
      tail?: string;
      outputRef?: string;
    }
);

/**
 * Where a user message came from (ADR-0013, ticket 11): the developer's own
 * words (a skill they ran, or words an extension's `input` handler changed,
 * are still theirs), an extension's message, a Memory Recall note, the
 * Handoff a session started from, or Quartermaster (a Handoff's drafting
 * instruction, or a message recorded `by: "quartermaster"`).
 */
export type MessageSource = "developer" | "extension" | "skill" | "memory" | "handoff" | "quartermaster";

/** The label of a session's first message when it is the Handoff it started from. */
export const handoffLabel = (sessionId: string) => `Handoff (from session ${sessionId.slice(0, 8)})`;

/** A session's Handoff message: the seq of the message that is the Handoff it started from, and that session's id. */
export type HandoffMessage = { seq: number; from: string };

/**
 * The message that is the Handoff a session started from: its first user
 * message no extension or note put there. Undefined for a session not
 * started from a Handoff.
 */
export function handoffMessage(events: readonly SessionEvent[]): HandoffMessage | undefined {
  const from = events.find((event) => event.type === "started_from");
  if (!from) return undefined;
  // A worker's brief (ADR-0023) is not a Handoff: it has no session it continues.
  if (from.kind === "brief") return undefined;
  const message = events.find((event) => event.type === "user_message" && event.by === undefined && event.writtenBy === undefined);
  return message ? { seq: Number(message.seq), from: String(from.sessionId) } : undefined;
}

/** A user message's source and the label to show for it; the label is undefined for the developer's own words, which a client calls "you". */
export function messageSource(event: SessionEvent, handoff: HandoffMessage | undefined): { source: MessageSource; label?: string } {
  if (isHandoffRequest(event)) return { source: "quartermaster", label: HANDOFF_REQUESTED };
  if (event.by === "quartermaster") return { source: "quartermaster", label: event.notice === "workflow" ? workflowLabel(event) : "Quartermaster" };
  if (handoff !== undefined && event.seq === handoff.seq) return { source: "handoff", label: handoffLabel(handoff.from) };
  const label = userLabel(event);
  const by = str(event.by);
  if (by === "memory") return { source: "memory", label: label! };
  if (by !== undefined) return { source: "extension", label: label! };
  if ((event.skill as { name?: unknown } | undefined)?.name !== undefined) return { source: "skill", label: label! };
  return label ? { source: "developer", label } : { source: "developer" };
}

/** A workflow stage's instructions (milestone thirteen), Quartermaster's: "Quartermaster (workflow feature, stage build)". */
function workflowLabel(event: SessionEvent): string {
  const workflow = event.workflow as { name?: unknown; stage?: unknown } | undefined;
  return typeof workflow?.name === "string" ? `Quartermaster (workflow ${workflow.name}, stage ${String(workflow.stage)})` : "Quartermaster (workflow)";
}

/** The label of the marker at a continued session's break. */
export const CONTINUED = "continued";
/** The break's label when the session was recovered: qm had stopped without ending it. */
export const RECOVERED = "recovered: qm had stopped without ending the session";


/** The label of a Handoff's drafting message, which Quartermaster wrote, not the developer. */
export const HANDOFF_REQUESTED = "Handoff requested by Quartermaster";

const str = (value: unknown) => (typeof value === "string" ? value : undefined);
const recordedSkillPath = (path: string) => path.replace(/\\/g, "/").toLowerCase();
const names = (value: unknown) => (Array.isArray(value) && value.length > 0 ? value.map(String) : undefined);

/** How each way of delivering a message is named in a label. */
const DELIVERED: Record<QueueKind | "nextTurn", string> = { steer: "steer", followUp: "follow-up", nextTurn: "next turn" };

/**
 * The label a user message shows in place of "you", naming its source (ADR-0013): an extension's
 * message, a recall note, a skill the developer ran, or a typed message an extension changed.
 * Undefined for the developer's own words, which the app labels itself.
 */
export function userLabel(event: SessionEvent): string | undefined {
  const delivery = str(event.delivery);
  const how = delivery && delivery in DELIVERED ? DELIVERED[delivery as keyof typeof DELIVERED] : undefined;
  const by = str(event.by);
  if (by === "memory") return "memory (recall)";
  if (by !== undefined) return `${by} (extension${how ? `, ${how}` : ""})`;
  const skill = (event.skill as { name?: unknown } | undefined)?.name;
  if (typeof skill === "string") return `you (skill ${skill})`;
  if (event.planning) return `you (${pickLabel(event.planning as PlanPick)})`;
  const changedBy = names(event.changedBy);
  if (changedBy) return `you (changed by ${changedBy.join(", ")})`;
  return undefined;
}

export function exchange(events: readonly SessionEvent[]): ExchangeItem[] {
  const items: ExchangeItem[] = [];
  // Keep the first preceding call for each ID, including calls without an inner name.
  const innerById = new Map<string, string | undefined>();
  const recordedSkills = new Map<string, string>();
  for (const event of events) {
    if (event.type !== "session_start" || !Array.isArray(event.skills)) continue;
    for (const skill of event.skills) {
      if (!skill || typeof skill !== "object") continue;
      const name = str((skill as { name?: unknown }).name);
      const path = str((skill as { path?: unknown }).path);
      const commandOnly = (skill as { commandOnly?: unknown }).commandOnly === true;
      if (name && path && !commandOnly) recordedSkills.set(recordedSkillPath(path), name);
    }
  }
  const handoff = handoffMessage(events);
  const plans = recordedPlans(events);
  let read: ReturnType<typeof storedOf> | undefined;
  for (const event of events) {
    const time = event.time;
    const message = (event.message ?? {}) as Record<string, unknown>;
    switch (event.type) {
      case "desktop_run": {
        // Only a workers' run that ended has a team update, so only its plan and report are looked up (#14).
        const status = (event.progress as Progress | undefined)?.status;
        if (status !== "complete" && status !== "blocked") break;
        const summary = teamUpdate(runOf(event, plans, read ??= storedOf(sessionOf(events))));
        if (summary) items.push({ ...summary, time });
        break;
      }
      case "user_message":
        if (event.by === "worker reports" || (event.by === "quartermaster" && event.notice === "workers")) break;
        // The HEAD-moved notice shows as its `head_moved` line.
        if (event.notice === "head_moved" && event.by === "quartermaster") break;
        // So does the checks notice, as its `checks_reported` line.
        if (event.notice === "checks" && event.by === "quartermaster") break;
        const { source, label } = messageSource(event, handoff);
        const images = Array.isArray(message.content) ? message.content.filter(isChatImage) : [];
        items.push({
          time,
          kind: "user",
          // A run being set up shows the developer's words; how to answer them, sent with them, is in the Inspector.
          text: event.planning ? str(event.typed) ?? "" : textOf(message.content),
          source,
          ...(images.length === 1 ? { image: images[0] } : {}),
          ...(images.length > 0 ? { images } : {}),
          ...(isHandoffRequest(event) ? { requestedBy: "quartermaster" as const } : {}),
          ...(label !== undefined ? { label } : {}),
          ...(isQueueKind(event.delivery) || event.delivery === "nextTurn" ? { delivery: event.delivery } : {}),
          ...(str(event.by) !== undefined ? { by: str(event.by) } : {}),
          ...(str(event.typed) !== undefined ? { typed: str(event.typed) } : {}),
          ...(names(event.changedBy) ? { changedBy: names(event.changedBy) } : {}),
        });
        break;
      case "assistant_message": {
        const thought = thinkingOf(message.content);
        if (thought !== undefined) items.push({ time, kind: "thinking", text: thought, ...(typeof event.thinkingMs === "number" ? { ms: event.thinkingMs } : {}) });
        const text = textOf(message.content);
        const stopReason = str(message.stopReason);
        const failed = stopReason === "error" || stopReason === "aborted";
        // A reply that is only a tool call shows as its tool_call item.
        if (text.length === 0 && !failed) break;
        items.push({
          time,
          kind: "reply",
          text,
          ...(stopReason ? { stopReason } : {}),
          ...(str(message.errorMessage) ? { errorMessage: str(message.errorMessage) } : {}),
        });
        break;
      }
      case "tool_call": {
        const id = String(event.toolCallId);
        if (!innerById.has(id)) innerById.set(id, str(event.inner));
        items.push({
          time,
          kind: "tool_call",
          toolCallId: String(event.toolCallId),
          name: String(event.name),
          ...(str(event.inner) ? { inner: str(event.inner) } : {}),
          arguments: event.arguments,
          ...(typeof event.skillName === "string"
            ? { skillName: event.skillName }
            : (() => {
                const inner = str(event.inner);
                const acting = inner ?? String(event.name);
                const original = inner ? (event.arguments as { arguments?: unknown } | undefined)?.arguments : event.arguments;
                const file = acting === "file" && original && typeof original === "object" ? original as { op?: unknown; path?: unknown; offset?: unknown; limit?: unknown } : undefined;
                const read = acting === "read"
                  ? original as { path?: unknown; offset?: unknown; limit?: unknown } | undefined
                  : file?.op === "read" ? file : undefined;
                const path = typeof read?.path === "string" && read.offset === undefined && read.limit === undefined ? read.path : undefined;
                const skillName = path ? recordedSkills.get(recordedSkillPath(path)) : undefined;
                return skillName ? { skillName } : {};
              })()),
          ...("previous" in event ? { previous: event.previous as PreviousContent } : {}),
        });
        break;
      }
      case "permission":
        items.push({
          time,
          kind: "permission",
          toolCallId: String(event.toolCallId),
          name: String(event.name),
          ...(str(event.inner) ? { inner: str(event.inner) } : {}),
          decision: String(event.decision),
          by: String(event.by),
          ...(str(event.how) ? { how: str(event.how) } : {}),
          ...(str(event.reason) !== undefined ? { reason: str(event.reason) } : {}),
          ...(event.rules !== undefined ? { rules: event.rules } : {}),
          ...(event.saved !== undefined ? { saved: event.saved } : {}),
        });
        break;
      case "tool_result": {
        // A `use_tool` result names the tool its call called, as the call's own item does.
        const inner = innerById.get(String(message.toolCallId));
        const backgroundJob = backgroundJobOf(inner ?? String(message.toolName), message.details, Boolean(names(event.changedBy)));
        items.push({
          time,
          kind: "tool_result",
          toolCallId: String(message.toolCallId),
          name: String(message.toolName),
          ...(inner ? { inner } : {}),
          text: textOf(message.content),
          isError: Boolean(message.isError),
          ...(backgroundJob ? { backgroundJob } : {}),
          ...(names(event.changedBy) ? { changedBy: names(event.changedBy) } : {}),
        });
        break;
      }
      case "interrupt":
        items.push({
          time,
          kind: "interrupt",
          turn: Number(event.turn),
          ...(str(event.during) ? { during: str(event.during) } : {}),
          ...(str(event.toolCallId) ? { toolCallId: str(event.toolCallId) } : {}),
        });
        break;
      case "warning":
        items.push({
          time,
          kind: "warning",
          ...(str(event.kind) ? { warning: str(event.kind) } : {}),
          ...(typeof event.turn === "number" ? { turn: event.turn } : {}),
          text: String(event.text ?? ""),
        });
        break;
      // Milestone twelve, ticket 03: a budget reached and the developer's answer, as warnings are shown.
      case "budget_reached":
      case "budget_decided":
        items.push({ time, kind: "warning", warning: event.type, text: budgetEventText(event) });
        break;
      case "turn_usage": {
        const usage = event as unknown as TurnUsage;
        // What a suggestion cost is in the totals; it is no turn of the conversation.
        if (usage.aside) break;
        const row = costRow(usage);
        items.push({ time, kind: "turn_usage", turn: row.turn, tokens: row.tokens, costText: row.costText, context: usage.context });
        break;
      }
      case "session_end":
        items.push({ time, kind: "session_end", reason: String(event.reason ?? "ended") });
        break;
      case "dialog": {
        const dialog = String(event.kind) as Extract<ExchangeItem, { kind: "dialog" }>["dialog"];
        items.push({
          time,
          kind: "dialog",
          by: String(event.by),
          dialog,
          title: String(event.title ?? ""),
          ...(str(event.message) !== undefined ? { message: str(event.message) } : {}),
          ...(Array.isArray(event.options) ? { options: event.options.map(String) } : {}),
          ...(str(event.placeholder) !== undefined ? { placeholder: str(event.placeholder) } : {}),
          ...(str(event.level) !== undefined ? { level: str(event.level) as NotifyLevel } : {}),
          ...(typeof event.answer === "boolean" || typeof event.answer === "string" ? { answer: event.answer } : {}),
          ...(event.ended === true ? { ended: true as const } : {}),
        });
        break;
      }
      case "model_changed": {
        const change = {
          provider: String(event.provider),
          model: String(event.model),
          ...(str(event.thinking) !== undefined ? { thinking: str(event.thinking)! } : {}),
          ...(typeof (event.contextLimit as { tokens?: unknown } | undefined)?.tokens === "number" ? { contextLimit: event.contextLimit as { tokens: number; source: string } } : {}),
        };
        // Why (milestone twelve): a role, a fallback after a rate limit; the developer's own pick says nothing more.
        const reason = readReason(event.reason);
        items.push({ time, kind: "model_changed", text: switchedText({ ...change, reason }), ...change, ...(reason ? { reason } : {}) });
        break;
      }
      case "session_resumed":
        items.push({ time, kind: "continued", label: event.recovered ? RECOVERED : CONTINUED });
        break;
      case "head_moved": {
        const moved = { from: String(event.from), to: String(event.to), commits: Array.isArray(event.commits) ? (event.commits as { sha: string; subject: string }[]) : [] };
        items.push({ time, kind: "head_moved", text: headMovedText(moved), ...moved });
        break;
      }
      case "checks_reported": {
        const reported = reportedOf(event);
        if (!reported) break;
        items.push({ time, kind: "checks_reported", text: checksReportedWords(reported), notice: checksNoticeText(reported), verified: reported.verified });
        break;
      }
      case "browser_action":
        if (event.screenshot || event.console || event.refused) items.push({...(event as unknown as import("./browser/tool.ts").BrowserActionFields),time,kind:"browser_action",sessionId:String(events[0]?.sessionId ?? "")});
        break;
      // A new worktree's setup that failed (`worktrees.setup`): no baseline was run, shown as warnings are.
      case "worktree_setup":
        if (event.ok === false) items.push({ time, kind: "warning", warning: "worktree_setup", text: setupWords(event as unknown as WorktreeSetupRun) });
        break;
      case "check_run":
        if (!isCheckRun(event)) break;
        items.push({
          time,
          kind: "check_run",
          text: checkRunWords(event),
          name: event.name,
          command: event.command,
          passed: event.exitCode === 0 && !event.timedOut && !event.missing && event.skipped === undefined,
          ...(event.baseline ? { baseline: true as const } : {}),
          ...(event.tail ? { tail: event.tail } : {}),
          ...(event.outputRef ? { outputRef: event.outputRef } : {}),
        });
        break;
      case "workflow_stage": {
        const fields = event as unknown as StageFields;
        items.push({ time, kind: "workflow", text: stageWords(fields), name: String(fields.name), stage: String(fields.stage), status: String(fields.status), ...(fields.approval === "pending" ? { gate: "pending" as const } : {}) });
        break;
      }
      case "workflow_gate": {
        const fields = event as unknown as GateFields;
        items.push({ time, kind: "workflow", text: gateWords(fields), name: String(fields.name), stage: String(fields.stage), decision: String(fields.decision) });
        break;
      }
      case "lookup_added":
        items.push({ time, kind: "lookup_added", source: String(event.source), tools: Array.isArray(event.tools) ? event.tools.map(String) : [] });
        break;
    }
  }
  return items;
}

/** A reply's thinking parts joined, blank ones (sent encrypted) as nothing; undefined when it has none. */
function thinkingOf(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined;
  const parts = content.filter((part) => part && typeof part === "object" && part.type === "thinking");
  if (parts.length === 0) return undefined;
  return parts
    .map((part) => (typeof part.thinking === "string" ? part.thinking.trim() : ""))
    .filter((text) => text.length > 0)
    .join("\n\n");
}

/** A recorded `budget_reached` or `budget_decided` in words (milestone twelve, ticket 03). */
function budgetEventText(event: SessionEvent): string {
  const e = event as unknown as { type: string; scope: BudgetScope; unit: string; notional?: true; limit: number; spent?: number; decision?: string; by?: number };
  const budget = { unit: String(e.unit), ...(e.notional ? { notional: true } : {}) };
  const which = e.scope === "session" ? "the session's" : e.scope === "tree" ? "the Session Tree's" : e.scope === "month" ? "this month's" : "today's";
  if (typeof event.blocked === "string") return "qm: Request stopped. " + event.blocked;
  if (typeof event.next === "number" || typeof event.reserved === "number") {
    const show = (n: unknown) => budgetAmount(Number(n), budget);
    return "qm: " + which + " limit was " + show(e.limit) + ". " + show(e.spent) + " spent, " + show(event.reserved ?? 0) +
      " reserved. The next request needed up to " + show(event.next ?? 1) + ".";
  }
  if (e.type === "budget_reached") return `qm: ${which} budget of ${budgetAmount(Number(e.limit), budget)} was reached (${budgetAmount(Number(e.spent), budget)} spent): requests paused.`;
  return e.decision === "raise"
    ? `qm: ${which} budget raised by ${budgetAmount(Number(e.by), budget)} to ${budgetAmount(Number(e.limit), budget)}.`
    : `qm: stopped at ${which} budget.`;
}
