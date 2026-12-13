import { historyCharacters, estimate } from "./size.ts";
import type { SessionEvent } from "../record.ts";
import { failedExit } from "./evidence.ts";
import { MASKING_SHARE_OF_HANDOFF, MASKING_SHARE_WITHOUT_HANDOFF, MIN_BATCH_SHARE, subjectOf } from "./masking.ts";

/**
 * History summaries (milestone 7B, ticket 05; ADR-0028): an experiment, off by
 * default. When a request would pass a share of the context limit, the older
 * messages (all but the newest `keep`) go as ONE user message carrying a
 * summary of them, instead of the messages themselves.
 *
 * The summary is written by Quartermaster from the messages alone, not by a
 * model: each user message (trimmed), each reply's text (trimmed) and each tool
 * call as one line naming what it was about and where its full output is
 * stored. It costs no request and is a pure function of the record, so a
 * replay reaches the same text. It is still recorded
 * (`history_summarised { range, text, reason, tokens, savedTokens }`) before
 * the request that first carries it, as masks are (ADR-0020): the rebuild
 * check, a continued session and the Inspector read the recorded text, never
 * a text worked out again.
 *
 * A summary always covers the conversation from its first message, so the
 * newest one recorded is the one in force: a later batch summarises the same
 * messages and more, and replaces the earlier summary whole. Summaries come in
 * batches, as masks do, to keep the provider's cached prefix: each one breaks
 * the cache from the first message on, so one runs only when it saves at least
 * `MIN_BATCH_SHARE` of the limit.
 *
 * The range never splits a tool call from its result: the first message kept
 * is always a reply (an `assistant` message), so every result of every call
 * the summary names is summarised with it, and the summary, a user message, is
 * followed by a reply on every wire.
 */

/** `history` in the layered settings. `contextShare` null: as `masking.contextShare`'s null, three quarters of `handoff.contextShare`, or 0.6 with handoffs off. */
export type HistorySettings = { summarise: boolean; contextShare: number | null; keep: number };

export const DEFAULT_HISTORY_SETTINGS: HistorySettings = { summarise: false, contextShare: null, keep: 20 };

/** Summarising as a session runs it, recorded on `session_start` as `summarise`: the share past which a batch is judged, and the newest messages never summarised. */
export type Summarising = { contextShare: number; keep: number };

/** The most characters of a user message the summary keeps; the task the developer gave is usually well under it. */
export const USER_CHARS = 2000;
/** The most characters of a reply's text the summary keeps. */
export const REPLY_CHARS = 300;

/** The summarising a new session runs with, or null when it is off. */
export function resolveSummarising(settings: HistorySettings, handoffShare: number | null): Summarising | null {
  if (!settings.summarise) return null;
  const contextShare = settings.contextShare ?? (handoffShare === null ? MASKING_SHARE_WITHOUT_HANDOFF : handoffShare * MASKING_SHARE_OF_HANDOFF);
  return { contextShare, keep: settings.keep };
}

/** The summarising a record's session ran with: what `session_start.summarise` holds, off for a record without it. */
export function recordedSummarising(start: SessionEvent | undefined): Summarising | null {
  const s = start?.summarise as { contextShare?: unknown; keep?: unknown } | null | undefined;
  if (!s || typeof s.contextShare !== "number" || typeof s.keep !== "number") return null;
  return { contextShare: s.contextShare, keep: s.keep };
}

/** A summary in force: the first `messages` of the conversation go as one user message with `text`. */
export type Summary = { messages: number; text: string };

type AnyMessage = { role?: string; content?: unknown; toolCallId?: string; toolName?: string; isError?: boolean; stopReason?: string; details?: any };

const count = (n: number) => n.toLocaleString("en-US");
const parts = (content: unknown): any[] => (typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content : []);
const textOf = (content: unknown) =>
  parts(content)
    .filter((part) => part?.type === "text" && typeof part.text === "string")
    .map((part) => part.text as string)
    .join("\n");
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const trimmed = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max)}... [${count(text.length - max)} more characters]`);

/**
 * The summary of `messages` (Pi's: `user`, `assistant` with its tool calls, `toolResult`), as the text
 * of the one message sent in their place. Pure: the same messages give the same text.
 */
export function summaryText(messages: readonly unknown[]): string {
  const results = new Map<string, AnyMessage>();
  for (const message of messages as AnyMessage[]) if (message?.role === "toolResult") results.set(String(message.toolCallId), message);
  const lines: string[] = [
    `[Summary of the conversation's first ${count(messages.length)} messages, written by Quartermaster from the session record, not by a model. ` +
      "The messages themselves are no longer sent. Each tool call is one line; the full output of each is stored at the path given, and can be read again.]",
  ];
  for (const message of messages as AnyMessage[]) {
    if (message?.role === "user") {
      const text = textOf(message.content).trim();
      if (text) lines.push("", `User: ${trimmed(text, USER_CHARS)}`);
    } else if (message?.role === "assistant") {
      if (message.stopReason === "error" || message.stopReason === "aborted") continue;
      const said = oneLine(textOf(message.content));
      if (said) lines.push("", `Assistant: ${trimmed(said, REPLY_CHARS)}`);
      for (const part of parts(message.content)) {
        if (part?.type !== "toolCall") continue;
        const { tool, subject } = subjectOf(String(part.name), part.arguments);
        const result = results.get(String(part.id));
        lines.push(`- ${tool}${subject ? ` ${subject}` : ""}: ${outcomeOf(result)}`);
      }
    }
  }
  return lines.join("\n");
}

/** What became of a call, in a few words: no result, an error, or its output's size and where it is stored. */
function outcomeOf(result: AnyMessage | undefined): string {
  if (!result) return "no result";
  const shown = result.details?.shown;
  const stored = shown && typeof shown.path === "string" && typeof shown.chars === "number";
  const chars = stored ? (shown.chars as number) : textOf(result.content).length;
  const exit = failedExit(result.details);
  const error = exit !== undefined ? "exit " + exit + ", " : result.isError ? "error, " : "";
  return `${error}${count(chars)} characters${stored ? `, stored: ${shown.path}` : ""}`;
}

/** The one message sent in place of the summarised ones. */
export function summaryMessage<T>(text: string): T {
  return { role: "user", content: [{ type: "text", text }], timestamp: 0 } as T;
}

/** `messages` with the summary in force applied: its first `summary.messages` replaced by the summary message. */
export function applySummary<T>(messages: readonly T[], summary: Summary | null): T[] {
  if (!summary || summary.messages <= 0) return messages as T[];
  return [summaryMessage<T>(summary.text), ...messages.slice(summary.messages)];
}

/**
 * Where a summary of `messages` may end: the largest index at or before `messages.length - keep`, after
 * `from`, that is a reply (an `assistant` message that did not fail), so no call is parted from its result
 * and the summary is followed by a reply. Null when there is none.
 */
export function summaryCut(messages: readonly unknown[], keep: number, from = 0): number | null {
  for (let at = Math.min(messages.length - keep, messages.length - 1); at > from; at--) {
    const m = (messages as AnyMessage[])[at];
    if (m?.role === "assistant" && m.stopReason !== "error" && m.stopReason !== "aborted") return at;
  }
  return null;
}

export type SummaryBatchInput = {
  /** The request's estimated size as it would go now, the summary in force (and any masks) applied. */
  tokens: number;
  /** The context limit in effect. */
  limit: number;
  summarising: Summarising;
};

export type SummaryBatch = Summary & { savedTokens: number; reason: string };

/**
 * The next summary, or null: none while the request is within the threshold, none when there is
 * nothing new to summarise past the newest `keep` messages, and none when it would save less than
 * `MIN_BATCH_SHARE` of the limit. `messages` are as they would be sent with no summary (masks applied);
 * the summary's text is built from them, and they include the ones `current` covers.
 */
export function chooseSummary(messages: readonly unknown[], current: Summary | null, { tokens, limit, summarising }: SummaryBatchInput): SummaryBatch | null {
  if (!(limit > 0) || tokens <= summarising.contextShare * limit) return null;
  const cut = summaryCut(messages, summarising.keep, current?.messages ?? 0);
  if (cut === null) return null;
  const text = summaryText(messages.slice(0, cut));
  const before = historyCharacters(applySummary(messages.slice(0, cut), current));
  const after = historyCharacters([summaryMessage(text)]);
  const savedTokens = estimate(before - after);
  if (savedTokens < MIN_BATCH_SHARE * limit) return null;
  const share = `${Math.round(summarising.contextShare * 100)}%`;
  return {
    messages: cut,
    text,
    savedTokens,
    reason: `the request was ≈ ${count(tokens)} tokens, past ${share} of the ${count(limit)} limit; the first ${count(cut)} messages, older than the newest ${count(messages.length - cut)}, go as one summary, saving ≈ ${count(savedTokens)} tokens`,
  };
}

/** The record's message events, in order: the conversation, one event per message. */
export const isMessageEvent = (event: SessionEvent) => event.type === "user_message" || event.type === "assistant_message" || event.type === "tool_result";

/** The summary in force for a request recorded at `before` (the last one, when left out): the newest `history_summarised` before it, from the record alone. */
export function summaryInForce(events: readonly SessionEvent[], before = Infinity): Summary | null {
  let found: Summary | null = null;
  for (const event of events) {
    if (event.seq >= before) break;
    if (event.type !== "history_summarised") continue;
    const range = event.range as { messages?: unknown } | undefined;
    if (typeof range?.messages === "number" && typeof event.text === "string") found = { messages: range.messages, text: event.text };
  }
  return found;
}

/** The `range` a `history_summarised` records: the count of messages from the first, and the record events they came from. */
export function summaryRange(events: readonly SessionEvent[], messages: number): { messages: number; fromSeq?: number; toSeq?: number } {
  const covered = events.filter(isMessageEvent).slice(0, messages);
  return { messages, ...(covered.length > 0 ? { fromSeq: covered[0]!.seq, toSeq: covered.at(-1)!.seq } : {}) };
}
