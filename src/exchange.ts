import type { Tokens, TurnUsage } from "./cost.ts";
import type { SessionEvent } from "./record.ts";
import { textOf } from "./message-text.ts";
import { costRow } from "./sessions.ts";
import { isHandoffRequest } from "./handoff.ts";
import type { PreviousContent } from "./tools/previous.ts";
import { isQueueKind, type QueueKind } from "./queue.ts";
import type { DialogKind, NotifyLevel } from "./dialogs.ts";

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
      requestedBy?: "quartermaster";
      label?: string;
      delivery?: QueueKind | "nextTurn";
      /** Who put the message there, when the developer did not type it (ticket 03): an extension's name, or `memory` (a recall note). `label` names it. */
      by?: string;
      /** What the developer typed, when an extension's `input` handler changed it (`changedBy`) or a skill was run (ticket 06). `text` is what was sent. */
      typed?: string;
      changedBy?: string[];
    }
  /** A model reply's text. Tool calls it made follow as `tool_call` items. */
  | { kind: "reply"; text: string; stopReason?: string; errorMessage?: string }
  /** `previous`: for `write`, what the file held before (tools/previous.ts), when the record has it. `inner`: for `use_tool`, the tool it calls (ticket 02). */
  | { kind: "tool_call"; toolCallId: string; name: string; inner?: string; arguments: unknown; previous?: PreviousContent }
  /** `how` (ticket 04) is absent from records made before it; `rules`/`saved` as `PermissionDecision` has them. */
  /** `how: "extension"` (ticket 03): an extension's `tool_call` handler blocked the call; `by` names it and `reason` is what the model was told. */
  | { kind: "permission"; toolCallId: string; name: string; inner?: string; decision: string; by: string; how?: string; reason?: string; rules?: unknown; saved?: unknown }
  /** `changedBy` (ticket 03): the extensions whose `tool_result` handlers changed the result; `text` is what was sent. */
  | { kind: "tool_result"; toolCallId: string; name: string; inner?: string; text: string; isError: boolean; changedBy?: string[] }
  | { kind: "interrupt"; turn: number; during?: string; toolCallId?: string }
  /** `warning` is the warning's own kind, e.g. `turn_cost`, `context_share`, `no_cache`. */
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
);

/** The label of the marker at a continued session's break. */
export const CONTINUED = "continued";


/** The label of a Handoff's drafting message, which Quartermaster wrote, not the developer. */
export const HANDOFF_REQUESTED = "Handoff requested by Quartermaster";

const str = (value: unknown) => (typeof value === "string" ? value : undefined);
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
  const changedBy = names(event.changedBy);
  if (changedBy) return `you (changed by ${changedBy.join(", ")})`;
  return undefined;
}

export function exchange(events: readonly SessionEvent[]): ExchangeItem[] {
  const items: ExchangeItem[] = [];
  for (const event of events) {
    const time = event.time;
    const message = (event.message ?? {}) as Record<string, unknown>;
    switch (event.type) {
      case "user_message":
        items.push({
          time,
          kind: "user",
          text: textOf(message.content),
          ...(isHandoffRequest(event)
            ? { requestedBy: "quartermaster" as const, label: HANDOFF_REQUESTED }
            : userLabel(event) !== undefined
              ? { label: userLabel(event) }
              : {}),
          ...(isQueueKind(event.delivery) || event.delivery === "nextTurn" ? { delivery: event.delivery } : {}),
          ...(str(event.by) !== undefined ? { by: str(event.by) } : {}),
          ...(str(event.typed) !== undefined ? { typed: str(event.typed) } : {}),
          ...(names(event.changedBy) ? { changedBy: names(event.changedBy) } : {}),
        });
        break;
      case "assistant_message": {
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
      case "tool_call":
        items.push({
          time,
          kind: "tool_call",
          toolCallId: String(event.toolCallId),
          name: String(event.name),
          ...(str(event.inner) ? { inner: str(event.inner) } : {}),
          arguments: event.arguments,
          ...("previous" in event ? { previous: event.previous as PreviousContent } : {}),
        });
        break;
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
        const call = items.find((item) => item.kind === "tool_call" && item.toolCallId === String(message.toolCallId));
        const inner = call?.kind === "tool_call" ? call.inner : undefined;
        items.push({
          time,
          kind: "tool_result",
          toolCallId: String(message.toolCallId),
          name: String(message.toolName),
          ...(inner ? { inner } : {}),
          text: textOf(message.content),
          isError: Boolean(message.isError),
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
      case "turn_usage": {
        const usage = event as unknown as TurnUsage;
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
      case "session_resumed":
        items.push({ time, kind: "continued", label: CONTINUED });
        break;
    }
  }
  return items;
}
