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
  | { kind: "user"; text: string; requestedBy?: "quartermaster"; label?: string; delivery?: QueueKind }
  /** A model reply's text. Tool calls it made follow as `tool_call` items. */
  | { kind: "reply"; text: string; stopReason?: string; errorMessage?: string }
  /** `previous`: for `write`, what the file held before (tools/previous.ts), when the record has it. `inner`: for `use_tool`, the tool it calls (ticket 02). */
  | { kind: "tool_call"; toolCallId: string; name: string; inner?: string; arguments: unknown; previous?: PreviousContent }
  /** `how` (ticket 04) is absent from records made before it; `rules`/`saved` as `PermissionDecision` has them. */
  | { kind: "permission"; toolCallId: string; name: string; inner?: string; decision: string; by: string; how?: string; rules?: unknown; saved?: unknown }
  | { kind: "tool_result"; toolCallId: string; name: string; inner?: string; text: string; isError: boolean }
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
            : {}),
          ...(isQueueKind(event.delivery) ? { delivery: event.delivery } : {}),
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
