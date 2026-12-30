import { failedExit, hasDiagnostic } from "./evidence.ts";
import { historyCharacters, estimate } from "./size.ts";
import type { SessionEvent } from "../record.ts";
import { opOf } from "../tools/file-op.ts";

/**
 * Masking (milestone seven, ADR-0020): an old tool result is sent as a
 * one-line reference to its stored full text instead of its text. It is the
 * only step that sends something other than the recorded message, so the
 * session records each decision (`context_masked`) before the request goes,
 * and everything here is a pure function of what the record holds: the
 * rebuild check, a continued session and `qm replay` all reach the same masks.
 *
 * Masks come in batches, to keep the provider's cached prefix: when a request
 * passes the threshold, every maskable result older than the newest `keep` is
 * masked at once, and only if that saves enough to be worth one cache break.
 */

/** `masking` in the layered settings. `contextShare` null: three quarters of `handoff.contextShare`, or 0.6 with handoffs off. */
export type MaskingSettings = { on: boolean; contextShare: number | null; keep: number };

export const DEFAULT_MASKING_SETTINGS: MaskingSettings = { on: false, contextShare: null, keep: 10 };

/** Masking as a session runs it, recorded on `session_start`: the share of the context limit past which a batch is judged, and the newest tool results never masked. */
export type Masking = { contextShare: number; keep: number; activationCap?: number; batchCap?: number };

export function maskThreshold(masking: Masking, limit: number): number {
  return Math.min(masking.contextShare * limit, masking.activationCap ?? Infinity);
}

/** With handoffs off there is no handoff to stay under. */
export const MASKING_SHARE_WITHOUT_HANDOFF = 0.6;
/** Of `handoff.contextShare`: masking has to come before the handoff to change anything. */
export const MASKING_SHARE_OF_HANDOFF = 0.75;
/** A result shown in fewer characters than this is left as it is. */
export const MASK_MIN_CHARS = 400;
/** A batch must save at least this share of the context limit, or it is not worth breaking the cache for. */
export const MIN_BATCH_SHARE = 0.05;

/** The masking a new session runs with, or null when it is off. */
export function resolveMasking(settings: MaskingSettings, handoffShare: number | null, maximum = false): Masking | null {
  if (!settings.on) return null;
  if (maximum) return {
    contextShare: settings.contextShare ?? 0.2, keep: settings.keep, batchCap: 8000,
    ...(settings.contextShare === null ? { activationCap: 64000 } : {}),
  };
  const contextShare = settings.contextShare ?? (handoffShare === null ? MASKING_SHARE_WITHOUT_HANDOFF : handoffShare * MASKING_SHARE_OF_HANDOFF);
  return { contextShare, keep: settings.keep };
}

/** The masking a record's session ran with: what `session_start` holds, off for a record from before masking. */
export function recordedMasking(start: SessionEvent | undefined): Masking | null {
  const m = start?.masking as Partial<Masking> | null | undefined;
  if (!m || typeof m.contextShare !== "number" || typeof m.keep !== "number") return null;
  return {
    contextShare: m.contextShare, keep: m.keep,
    ...(typeof m.activationCap === "number" && m.activationCap > 0 ? { activationCap: m.activationCap } : {}),
    ...(typeof m.batchCap === "number" && m.batchCap > 0 ? { batchCap: m.batchCap } : {}),
  };
}

const count = (n: number) => n.toLocaleString("en-US");

/** What a call was about, in a few words: the path it read, the page it opened, the command it ran, what it searched for. */
export function subjectOf(toolName: string, args: any): { tool: string; subject: string } {
  // A call through the lookup is named by the tool it used.
  if (toolName === "use_tool" && typeof args?.name === "string") return subjectOf(args.name, args.arguments);
  // A `file` call (milestone 7B) by its op: "file read src/a.ts".
  const op = opOf(toolName, args);
  if (op) return { ...subjectOf(op, args), tool: `${toolName} ${op}` };
  const value = [args?.path, args?.url, args?.command, args?.pattern, args?.query].find((v) => typeof v === "string" && v.length > 0) as string | undefined;
  const line = (value ?? "").split(/\r?\n/)[0]!.trim();
  return { tool: toolName, subject: line.length <= 80 ? line : `${line.slice(0, 80)}...` };
}

/** The line sent in place of a masked result. */
export function maskText(toolName: string, args: unknown, stored: { chars: number; path: string }): string {
  const { tool, subject } = subjectOf(toolName, args);
  return `[Output of ${tool}${subject ? ` ${subject}` : ""}, ${count(stored.chars)} characters, not resent: ${stored.path}]`;
}

/** A tool result as masking sees it, in the order the results were recorded. */
export type MaskItem = {
  id: string;
  /** The characters it is sent with now. */
  chars: number;
  /** The line that would replace it; null when it cannot be masked (no stored output, or content that is not all text). */
  mask: string | null;
};

type AnyMessage = { isError?: boolean; role?: string; content?: unknown; toolCallId?: string; toolName?: string; details?: any };

const textParts = (content: unknown): { type: string; text?: string }[] => (Array.isArray(content) ? content : []);

/**
 * Each tool result's item, by the result's message object, with what it was worked out from. A history is
 * the same messages request after request and an item is a pure function of its message and its call's
 * arguments, so the diagnostic scan of a result's text runs once, not on every request.
 */
const itemsOf = { protected: new WeakMap<object, CachedItem>(), plain: new WeakMap<object, CachedItem>() };
type CachedItem = { args: unknown; content: unknown; details: unknown; isError: unknown; item: MaskItem };

/** Every tool result among `messages` (Pi's: `assistant` replies carry the calls, `toolResult` the results), with the line that would mask it. */
export function maskItems(messages: readonly unknown[], protectFailures = false): MaskItem[] {
  const args = new Map<string, unknown>();
  const items: MaskItem[] = [];
  for (const message of messages as AnyMessage[]) {
    if (message?.role === "assistant") {
      for (const part of textParts(message.content) as any[]) if (part?.type === "toolCall") args.set(String(part.id), part.arguments);
    } else if (message?.role === "toolResult") {
      const callArgs = args.get(String(message.toolCallId));
      const cache = protectFailures ? itemsOf.protected : itemsOf.plain;
      const known = cache.get(message);
      if (known && known.args === callArgs && known.content === message.content &&
          known.details === message.details && known.isError === message.isError && known.item.id === String(message.toolCallId)) {
        items.push(known.item);
        continue;
      }
      const parts = textParts(message.content);
      const allText = parts.length > 0 && parts.every((part) => part?.type === "text" && typeof part.text === "string");
      const shown = message.details?.shown;
      const stored = shown && typeof shown.sha256 === "string" && typeof shown.path === "string" && typeof shown.chars === "number";
      // A shell process returning a nonzero status is a successful tool invocation.
      const failed = message.isError || failedExit(message.details) !== undefined ||
        (protectFailures && message.details?.exitCode === 0 && parts.some(p => p.text && hasDiagnostic(p.text)));
      const id = String(message.toolCallId);
      const item: MaskItem = {
        id,
        chars: parts.reduce((sum, part) => sum + (typeof part?.text === "string" ? part.text.length : 0), 0),
        mask: allText && stored && !(protectFailures && failed) ? maskText(String(message.toolName ?? ""), callArgs, shown) : null,
      };
      cache.set(message, { args: callArgs, content: message.content, details: message.details, isError: message.isError, item });
      items.push(item);
    }
  }
  return items;
}

export type BatchInput = {
  /** The request's estimated size as it would go now, masks in force applied. */
  tokens: number;
  /** The context limit in effect. */
  limit: number;
  masking: Masking;
  cache?: { cacheRead: number; input: number; cacheWrite: number };
};

export type Batch = { toolCallIds: string[]; savedTokens: number; reason: string };

/**
 * The next batch, or null: none while the request is within the threshold,
 * and none when masking everything maskable older than the newest `keep`
 * results would save less than `MIN_BATCH_SHARE` of the limit.
 */
export function chooseBatch(items: readonly MaskItem[], masked: ReadonlySet<string>, { tokens, limit, masking, cache }: BatchInput): Batch | null {
  if (!(limit > 0) || tokens <= maskThreshold(masking, limit)) return null;
  const old = items.slice(0, Math.max(0, items.length - masking.keep));
  const chosen = old.filter((item) => item.mask !== null && !masked.has(item.id) && item.chars >= MASK_MIN_CHARS && item.chars > item.mask.length);
  const savedTokens = estimate(chosen.reduce((sum, item) => sum + item.chars - item.mask!.length, 0));
  if (chosen.length === 0 || savedTokens < Math.min(MIN_BATCH_SHARE * limit, masking.batchCap ?? Infinity)) return null;
  // A warm prefix may cost more to replace than this batch saves. Pressure overrides the deferral.
  if (cache && tokens < limit * 0.8 && cache.cacheRead > cache.input + cache.cacheWrite + 2 * savedTokens) return null;
  const threshold = maskThreshold(masking, limit);
  const trigger = threshold < masking.contextShare * limit ? `the ${count(threshold)} token threshold`
    : `${Math.round(masking.contextShare * 100)}% of the ${count(limit)} limit`;
  return {
    toolCallIds: chosen.map((item) => item.id),
    savedTokens,
    reason: `the request was ≈ ${count(tokens)} tokens, past ${trigger}; ${count(chosen.length)} tool output${chosen.length === 1 ? "" : "s"} older than the newest ${masking.keep} go as references, saving ≈ ${count(savedTokens)} tokens`,
  };
}

/** `messages` with each masked result's content replaced by its line. Messages not masked are returned as they are. */
export function applyMasks<T>(messages: readonly T[], masks: ReadonlyMap<string, string>): T[] {
  if (masks.size === 0) return messages as T[];
  return messages.map((message) => {
    const m = message as AnyMessage;
    const text = m?.role === "toolResult" ? masks.get(String(m.toolCallId)) : undefined;
    if (text === undefined) return message;
    // The same masked message each time, so it is sized once (size.ts) like the rest of the history.
    const known = maskedOf.get(m);
    if (known?.text === text && known.content === m.content) return known.masked as T;
    const masked = { ...m, content: [{ type: "text", text }] };
    maskedOf.set(m, { text, content: m.content, masked });
    return masked as T;
  });
}

/** Each masked message, by the message it masks and the line it went as. */
const maskedOf = new WeakMap<object, { text: string; content: unknown; masked: object }>();

/** The estimated tokens of a request made of `messages` and `fixedChars` of system prompt and tool definitions. */
export function estimateRequest(messages: readonly unknown[], fixedChars: number): number {
  return estimate(historyCharacters(messages) + fixedChars);
}

/** Replace only fresh, byte-identical, unabridged reads. Never change a prior request's prefix. */
export function repeatedResults(messages: readonly unknown[], masked: ReadonlyMap<string, string>, evidence = false) {
  const history = messages as AnyMessage[];
  const last = history.findLastIndex(m => m.role === "assistant");
  const references = new Map<string, string>();
  if (last < 0 || !history.slice(last + 1).some(m => m.role === "toolResult")) return references;
  const args = new Map<string, unknown>();
  const seen = new Set<string>();
  for (const [index, m] of history.entries()) {
    if (m.role === "assistant") {
      for (const call of textParts(m.content) as any[]) if (call.type === "toolCall") args.set(call.id, call.arguments);
      continue;
    }
    const id = m.toolCallId;
    const shown = m.details?.shown;
    if (m.role !== "toolResult" || !id || masked.has(id) || m.isError || failedExit(m.details) !== undefined ||
        !args.has(id) || !["read", "find", "grep", "ls"].includes(m.toolName ?? "") ||
        shown?.rule !== "whole" || !shown.path || !shown.sha256 || !(shown.chars >= (evidence ? 512 : 1000))) continue;
    const parts = textParts(m.content);
    if (parts.length !== 1 || parts[0]?.type !== "text" || parts[0].text?.length !== shown.chars) continue;
    const input = args.get(id);
    // Built-in reads and searches have flat arguments. Key order has no effect.
    const fields = evidence && input && typeof input === "object" && !Array.isArray(input)
      ? Object.keys(input).sort().map(key => [key, (input as Record<string, unknown>)[key]]) : input;
    const key = JSON.stringify([m.toolName, fields, shown.sha256]);
    if (index > last && seen.has(key)) {
      const line = repeatLine(maskText(m.toolName!, args.get(id), shown));
      if (line.length < shown.chars && (!evidence || shown.chars - line.length >= 128)) references.set(id, line);
    } else seen.add(key);
  }
  return references;
}

const repeatLine = (line: string) => "[Identical to earlier result in context] " + line;

/** The masks in force for a request recorded at `before` (every mask, when left out): tool call id to the line sent, from the record alone. */
export function masksInForce(events: readonly SessionEvent[], before = Infinity): Map<string, string> {
  const ids = new Set<string>();
  const repeats = new Set<string>();
  for (const event of events) {
    if (event.seq >= before) break;
    if (event.type === "context_masked" && Array.isArray(event.toolCallIds)) for (const id of event.toolCallIds) {
      ids.add(String(id));
      if (event.rule === "repeat") repeats.add(String(id));
    }
  }
  if (ids.size === 0) return new Map<string, string>();
  const messages = events.filter((event) => event.type === "assistant_message" || event.type === "tool_result").map((event) => event.message);
  return maskLines(maskItems(messages), ids, repeats);
}

/** The masks in force given every tool result's item (`maskItems` of the record's messages) and the ids masked so far, those masked as repeats among them. */
export function maskLines(items: readonly MaskItem[], ids: ReadonlySet<string>, repeats: ReadonlySet<string>): Map<string, string> {
  const masks = new Map<string, string>();
  if (ids.size === 0) return masks;
  for (const item of items) if (ids.has(item.id) && item.mask !== null) masks.set(item.id, repeats.has(item.id) ? repeatLine(item.mask) : item.mask);
  return masks;
}
