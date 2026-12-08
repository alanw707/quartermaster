import type { Tokens, TurnUsage } from "./cost.ts";
import type { SessionEvent } from "./record.ts";
import { costRow } from "./sessions.ts";

/**
 * A session's conversation as the app shows it: what was said and done, in
 * record order. A pure function of the record's events (ADR-0003); requests,
 * blocks and other bookkeeping events are left out.
 */
export type ConversationItem = { time: string } & (
  | { kind: "user"; text: string }
  /** A model reply's text. Tool calls it made follow as `tool_call` items. */
  | { kind: "reply"; text: string; stopReason?: string; errorMessage?: string }
  | { kind: "tool_call"; toolCallId: string; name: string; arguments: unknown }
  | { kind: "permission"; toolCallId: string; name: string; decision: string; by: string }
  | { kind: "tool_result"; toolCallId: string; name: string; text: string; isError: boolean }
  | { kind: "interrupt"; turn: number; during?: string; toolCallId?: string }
  /** `warning` is the warning's own kind, e.g. `turn_cost`, `context_share`, `no_cache`. */
  | { kind: "warning"; warning?: string; turn?: number; text: string }
  | { kind: "turn_usage"; turn: number; tokens: Tokens; costText: string; context?: TurnUsage["context"] }
  | { kind: "session_end"; reason: string }
);

/** The text parts of a message's content, joined. A bare string is the text itself. */
export function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((part) => part && typeof part === "object" && part.type === "text" && typeof part.text === "string")
    .map((part) => part.text as string)
    .join("");
}

const str = (value: unknown) => (typeof value === "string" ? value : undefined);

export function conversation(events: readonly SessionEvent[]): ConversationItem[] {
  const items: ConversationItem[] = [];
  for (const event of events) {
    const time = event.time;
    const message = (event.message ?? {}) as Record<string, unknown>;
    switch (event.type) {
      case "user_message":
        items.push({ time, kind: "user", text: textOf(message.content) });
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
        items.push({ time, kind: "tool_call", toolCallId: String(event.toolCallId), name: String(event.name), arguments: event.arguments });
        break;
      case "permission":
        items.push({
          time,
          kind: "permission",
          toolCallId: String(event.toolCallId),
          name: String(event.name),
          decision: String(event.decision),
          by: String(event.by),
        });
        break;
      case "tool_result":
        items.push({
          time,
          kind: "tool_result",
          toolCallId: String(message.toolCallId),
          name: String(message.toolName),
          text: textOf(message.content),
          isError: Boolean(message.isError),
        });
        break;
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
    }
  }
  return items;
}
