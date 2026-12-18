import { sizedJson, IMAGE_TOKENS, characterWeight } from "./context/size.ts";
import { countTokensLocally, messageCharacters, type Tokens } from "./cost.ts";
import { masksInForce } from "./context/masking.ts";
import { isMessageEvent } from "./context/summary.ts";
import type { SessionEvent } from "./record.ts";
import { opOf } from "./tools/file-op.ts";
import { failedStatement, rebuildRequest, requestEvents, sha256, verifiedStatement } from "./requests.ts";
import { checkMessages, checkMessagesInBody, rebuildFailedStatement, rebuiltStatement, type ExplainedMessage, type MessageCheck } from "./rebuild-check.ts";
import { handoffMessage, messageSource, type HandoffMessage } from "./exchange.ts";
import { prefixChangeAt } from "./warnings.ts";
import { logicalTurns, usageTurn } from "./turns.ts";
import { validSystemSpans, type SystemSpan } from "./prompt-provenance.ts";

/**
 * The Inspector (GLOSSARY): pure functions of a session's events that list
 * the requests a session sent and take one apart. Nothing here reads files
 * or writes to the record (ADR-0003); the serve API returns what these
 * return, and the Context Usage Report builds on `inspectRequest`.
 */

/** One request in a session's list. */
export type RequestSummary = {
  /** The request's number in the session, from 1. */
  index: number;
  /** The turn that sent it, from 1. */
  turn: number;
  /** Bytes sent, or null when the body could not be captured. */
  byteLength: number | null;
  /** Only explicit runner evidence attributes a stop. Old aborts stay neutral. */
  interruption?: "steered" | "cancelled" | "interrupted";
  /** The provider refused it, the connection failed, or its reply ended in an error. */
  failed: boolean;
  /** It resent the request before it, which had failed. */
  retry: boolean;
  /**
   * What the response reported, in tokens: `sent` is the whole input (input + cached-read +
   * cache-write), of which `input` was neither read from nor written to the cache, `cached` was
   * read from cache and `written` written to it. Null, never zeros, when nothing answered the
   * request or the response carried no usage: not reported is not the same as none.
   */
  tokens: RequestTokens | null;
  /** Why the reply stopped, as the provider said: `toolUse`, `stop`, `length`, `error`, `aborted`; null when nothing answered. */
  stop: string | null;
  /** The tools the reply called, in order, their long text arguments cut short. */
  calls: RequestCall[];
  /** From the request to its reply, in milliseconds; null when either time is missing. */
  ms: number | null;
  /** It read fewer tokens from cache than the answered request before it, which read some: the cache broke here. */
  cacheMiss: boolean;
};

/**
 * One request's tokens as its response reported them (see `RequestSummary.tokens`).
 * `cacheReported` is false when the request's turn noted a response with no
 * cached-token count (TurnUsage.cacheReported): any cached reads are then
 * inside `input`, and `cached` and `written` say nothing.
 */
export type RequestTokens = { sent: number; input: number; cached: number; written: number; output: number; cacheReported: boolean };

/** A tool call a reply made, as the record has it, text arguments longer than `CALL_TEXT` cut. */
export type RequestCall = { name: string; arguments: unknown };
const CALL_TEXT = 300;

/** A value with every string longer than `CALL_TEXT` cut, so a call's arguments stay small. */
function shortened(value: unknown): unknown {
  if (typeof value === "string") return value.length > CALL_TEXT ? `${value.slice(0, CALL_TEXT)}…` : value;
  if (Array.isArray(value)) return value.map(shortened);
  if (typeof value === "object" && value !== null) return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, shortened(inner)]));
  return value;
}

/** Where each request sits in the record, and what followed it. */
type Placement = {
  event: SessionEvent;
  index: number;
  turn: number;
  failed: boolean;
  interruption?: RequestSummary["interruption"];
  retry: boolean;
  /** The assistant message that answered it, if any. */
  response: Record<string, any> | undefined;
  /** When that message was recorded. */
  responseTime: string | undefined;
  /** False when its turn noted a response with no cached-token count. */
  cacheReported: boolean;
};

/**
 * Read the record in order: a request belongs to the turn after the last
 * `turn_usage` before it, numbered as the developer counts turns (`logicalTurns`:
 * a model fallback does not start a new one); it is answered by the first `assistant_message`
 * after it and before the next request; `request_failed` and
 * `request_retry` name the request they are about.
 */
function placements(events: readonly SessionEvent[]): Placement[] {
  const placed: Placement[] = [];
  const failed = new Set<number>();
  const retried = new Set<number>();
  const cacheUnreported = new Set<number>();
  const completed = logicalTurns();
  let turn = 1;
  let current: Placement | undefined;
  for (const event of events) {
    const done = completed(event);
    turn = done + 1;
    if (event.type === "turn_usage") {
      if (event.cacheReported === false) cacheUnreported.add(usageTurn(event, done));
      current = undefined;
    } else if (event.type === "request") {
      current = { event, index: Number(event.index), turn, failed: false, retry: false, response: undefined, responseTime: undefined, cacheReported: true };
      placed.push(current);
    } else if (event.type === "request_failed") {
      failed.add(Number(event.request));
    } else if (event.type === "request_retry" && event.waitFrom !== "renewed-token") {
      retried.add(Number(event.request));
    } else if (event.type === "assistant_message" && current && !current.response) {
      current.response = event.message as Record<string, any>;
      current.responseTime = event.time;
      if (event.interruption === "steered" || event.interruption === "cancelled") current.interruption = event.interruption;
      else if (current.response?.stopReason === "aborted") current.interruption = "interrupted";
    }
  }
  for (const p of placed) {
    const stop = p.response?.stopReason;
    if (failed.has(p.index)) delete p.interruption;
    p.failed = failed.has(p.index) || (!p.interruption && stop === "error");
    p.retry = retried.has(p.index - 1);
    p.cacheReported = !cacheUnreported.has(p.turn);
  }
  return placed;
}

/** Same failure rules as the Inspector, without formatting tool arguments. */
export function failedRequestCount(events: readonly SessionEvent[]): number {
  return placements(events).reduce((n, request) => n + Number(request.failed), 0);
}

/** A request's reported tokens, or null when nothing answered it or its response carried no usage. */
function reportedTokens(p: Placement): RequestSummary["tokens"] {
  if (!p.response?.usage) return null;
  const t = tokensOf(p.response.usage);
  const sent = t.input + t.cacheRead + t.cacheWrite;
  if (sent === 0 && t.output === 0) return null;
  return { sent, input: t.input, cached: t.cacheRead, written: t.cacheWrite, output: t.output, cacheReported: p.cacheReported };
}

/** Same response boundaries as the Inspector, without formatting any tool arguments. */
export function reportedUsageByRequest(events: readonly SessionEvent[]) {
  return new Map(placements(events).map(p => {
    const usage = p.response?.usage;
    const valid = usage && [usage.input, usage.output, usage.cacheRead ?? 0, usage.cacheWrite ?? 0]
      .every(n => Number.isSafeInteger(n) && n >= 0);
    return [p.event.seq, valid ? reportedTokens(p) : null] as const;
  }));
}

function summaryOf(p: Placement, before: RequestSummary["tokens"]): RequestSummary {
  const tokens = reportedTokens(p);
  const content: unknown[] = Array.isArray(p.response?.content) ? p.response!.content : [];
  const calls = content.flatMap((part: any) => (part?.type === "toolCall" && typeof part.name === "string" ? [{ name: part.name, arguments: shortened(part.arguments) }] : []));
  const sentAt = Date.parse(p.event.time);
  const answeredAt = p.responseTime ? Date.parse(p.responseTime) : NaN;
  return {
    index: p.index,
    turn: p.turn,
    byteLength: typeof p.event.byteLength === "number" ? p.event.byteLength : null,
    failed: p.failed,
    ...(p.interruption ? { interruption: p.interruption } : {}),
    retry: p.retry,
    tokens,
    stop: typeof p.response?.stopReason === "string" ? p.response.stopReason : null,
    calls,
    ms: Number.isFinite(sentAt) && Number.isFinite(answeredAt) ? Math.max(0, answeredAt - sentAt) : null,
    cacheMiss: !!tokens?.cacheReported && !!before?.cacheReported && before.cached > 0 && tokens.cached < before.cached,
  };
}

function priorUsage(p: Placement, tokens = reportedTokens(p)) {
  return p.failed || p.interruption ? null : tokens;
}

/** The summaries of placed requests, each told whether the cache broke against the answered request before it. */
function summarise(placed: Placement[]): RequestSummary[] {
  let before: RequestSummary["tokens"] = null;
  return placed.map((p) => {
    const summary = summaryOf(p, before);
    before = priorUsage(p, summary.tokens) ?? before;
    return summary;
  });
}

/**
 * Every request the session sent, in order: not only each turn's last but
 * failed requests and their retries too, each with its bytes when they were
 * captured and the usage its response reported, or null when it reported none.
 */
export function allRequests(events: SessionEvent[]): RequestSummary[] {
  return summarise(placements(events));
}

export type ContextMode = "latest" | "full";
export const LARGE_REQUEST_BYTES = 1_000_000;

/** The report needs each answered request's split, not its predecessor or the full body after inspection. */
export function contextRequests(events: SessionEvent[]) {
  const provenance = provenanceOf(events.find(e => e.type === "session_start"));
  const mcp = mcpRegistrations(provenance);
  const refreshes = events.filter(e => e.type === "skills_refreshed");
  const firstAttributedMessage = events.find(hasUserAttribution)?.seq ?? Infinity;
  const firstMcpEvidence = mcp.size ? events.find(e => e.type === "tool_call" && (e.name === "tool_search" ||
    (e.name === "use_tool" && typeof e.inner === "string" && mcp.has(e.inner)) ||
    (typeof e.name === "string" && mcp.has(e.name))))?.seq ?? Infinity : Infinity;
  return placements(events).map(place => ({
    index: place.index,
    seq: place.event.seq,
    turn: place.turn,
    successful: !place.failed && !place.interruption && !!place.response,
    bytes: Number(place.event.byteLength),
    inspect(mode: ContextMode) {
      const result = analyse(events, place, mode === "latest");
      if (!result.ok) return result;
      const seq = place.event.seq;
      const align = firstMcpEvidence < seq;
      const checked = align || firstAttributedMessage < seq ? checkMessagesInBody(events, seq, result.body, align) : undefined;
      const parts = withBreakdown(events, seq, result, checked, undefined, refreshes);
      return { ok: true as const, parts, split: result.split };
    },
  }));
}

/** The request list by its earlier name: the same as `allRequests`. */
export const listRequests = allRequests;

/** A turn as the request list heads it: the developer's message that started it. */
export type TurnHead = { turn: number; message: string | null };
const HEAD_CHARACTERS = 160;

/**
 * Each turn's opening message, by the same turn numbering as the requests: the
 * first message the developer sent in it (not an extension's or a note), on one line.
 */
export function turnHeads(events: SessionEvent[]): TurnHead[] {
  const heads: TurnHead[] = [];
  const seen = new Set<number>();
  const completed = logicalTurns();
  let turn = 1;
  for (const event of events) {
    turn = completed(event) + 1;
    if (event.type === "turn_usage") continue;
    if (event.type !== "user_message" || seen.has(turn)) continue;
    const workflow = event.workflow as { name?: unknown; stage?: unknown } | undefined;
    const stage = typeof workflow?.name === "string" && typeof workflow.stage === "string" ? "Workflow " + workflow.name + " · " + workflow.stage : undefined;
    if (event.by !== undefined && !stage) continue;
    seen.add(turn);
    const content = (event.message as { content?: unknown } | undefined)?.content;
    const text =
      typeof content === "string"
        ? content
        : Array.isArray(content)
          ? content.map((block: any) => (block?.type === "text" && typeof block.text === "string" ? block.text : "")).join(" ")
          : "";
    const line = stage ?? text.replace(/\s+/g, " ").trim();
    heads.push({ turn, message: line === "" ? null : line.length > HEAD_CHARACTERS ? `${line.slice(0, HEAD_CHARACTERS)}…` : line });
  }
  return heads;
}

// ----------------------------------------------------------- tool results

/**
 * One tool result and what sending it cost (Tool Result Cost, GLOSSARY): a
 * result is sent again in every request after it, so a large one read early
 * costs input tokens in every request that follows.
 */
export type ToolResultCost = {
  repeatOf?: string;
  toolCallId: string;
  /** The tool that made it; a call through the lookup (`use_tool`) is named by the tool it used. */
  tool: string;
  /** What the call was about, in a few words: the path it read, the command it ran, what it searched for; "" when none. */
  subject: string;
  /** Characters of what the first request carrying it sent: its text, or its mask line when a batch masked it before it was ever sent. Its text when no request carried it. */
  characters: number;
  /** How many requests carried it: every request recorded after it, failed ones and retries included, since each was sent with it. */
  sent: number;
  /** Of those, how many carried its one-line mask instead of its text (ADR-0020). */
  masked: number;
  /** Input tokens it cost over those requests, counted locally (`countTokensLocally`) on what each one sent. An estimate. */
  estimatedTokens: number;
};

/** A tool's results, the costliest first, with their sums. */
export type ToolResultCostsByTool = { tool: string; calls: ToolResultCost[]; characters: number; sent: number; estimatedTokens: number };

/** A session's tool results by tool, the costliest tool first, and the estimated tokens of them all. */
export type ToolResultCosts = { tools: ToolResultCostsByTool[]; estimatedTokens: number };

const SUBJECT_CHARACTERS = 80;

/** What a call was about, from its arguments: the path, URL, command, pattern or query, on one line. */
function subjectOf(args: unknown): string {
  const a = isObject(args) ? args : {};
  const value = [a.path, a.url, a.command, a.pattern, a.query].find((v) => typeof v === "string" && v.length > 0) as string | undefined;
  const line = (value ?? "").split(/\r?\n/)[0]!.trim();
  return line.length <= SUBJECT_CHARACTERS ? line : `${line.slice(0, SUBJECT_CHARACTERS)}…`;
}

/**
 * Each tool result a session recorded, with the characters it was first sent
 * with, how many requests carried it and the input tokens that cost, summed
 * by tool. A request carries a result when it was recorded after it; from the
 * first request after a masking batch that names it (the requests
 * `masksInForce(events, request.seq)` gives its mask for), it carries the mask
 * line instead. From the first request after a history summary that covers it
 * (ADR-0028), no request carries it. Pure: a function of the record alone.
 */
export function toolResultCosts(events: SessionEvent[]): ToolResultCosts {
  const requests = requestEvents(events).map((e) => e.seq);
  // The requests after `seq` and before `until`: those that carried a result recorded at `seq`.
  // Events are ordered. Two lower bounds avoid allocating a filtered
  // copy of the request list for every tool result.
  const before = (seq: number) => {
    let lo = 0, hi = requests.length;
    while (lo < hi) {
      const mid = lo + Math.floor((hi - lo) / 2);
      if (requests[mid]! < seq) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const requestsAfter = (seq: number, until = Infinity) =>
    Math.max(0, (until === Infinity ? requests.length : before(until)) - before(seq + 1));
  // Each result's message, by its event's seq, to the first history summary that covers it.
  const summarisedAt = new Map<number, number>();
  const messageSeqs: number[] = [];
  let covered = 0;
  for (const event of events) {
    if (isMessageEvent(event)) messageSeqs.push(event.seq);
    if (event.type === "history_summarised") {
      const n = Number((event.range as { messages?: unknown } | undefined)?.messages ?? 0);
      while (covered < Math.min(n, messageSeqs.length)) summarisedAt.set(messageSeqs[covered++]!, event.seq);
    }
  }
  // Each masked result's line, and the batch that first named it: the same masks
  // `masksInForce` gives request by request, found in one pass over the record.
  const lines = masksInForce(events);
  const maskedAt = new Map<string, number>();
  const calls = new Map<string, SessionEvent>();
  for (const event of events) {
    if (event.type === "tool_call") calls.set(String(event.toolCallId), event);
    if (event.type === "context_masked" && Array.isArray(event.toolCallIds)) {
      for (const id of event.toolCallIds) if (!maskedAt.has(String(id))) maskedAt.set(String(id), event.seq);
    }
  }

  const originals = new Map<string, string>();
  const costs: ToolResultCost[] = [];
  for (const event of events) {
    if (event.type !== "tool_result") continue;
    const message = (event.message ?? {}) as { toolCallId?: unknown; toolName?: unknown };
    const id = String(message.toolCallId);
    const call = calls.get(id);
    const via = typeof call?.inner === "string";
    const name = via ? String(call!.inner) : String(call?.name ?? message.toolName ?? "?");
    const args = via ? (call!.arguments as { arguments?: unknown } | undefined)?.arguments : call?.arguments;
    // A `file` call (milestone 7B) by its op, so reads and changes are told apart: "file read", "file edit".
    const op = opOf(name, args);
    const tool = op ? `${name} ${op}` : name;
    const text = messageCharacters(message, 0);
    const until = summarisedAt.get(event.seq) ?? Infinity;
    const sent = requestsAfter(event.seq, until);
    const line = lines.get(id);
    const from = maskedAt.get(id);
    const masked = line !== undefined && from !== undefined ? requestsAfter(Math.max(from, event.seq), until) : 0;
    const whole = sent - masked;
    // Match the complete arguments and stored bytes, never the truncated
    // subject. This is historical evidence only. No read is skipped.
    const digest = (event.message as { details?: { shown?: { sha256?: unknown } }; isError?: boolean })?.details?.shown?.sha256;
    let repeatOf: string | undefined;
    if (["read", "file read", "grep", "find", "ls"].includes(tool) && args && typeof digest === "string" && !(event.message as { isError?: boolean }).isError) {
      const fingerprint = JSON.stringify([tool, args, digest]);
      repeatOf = originals.get(fingerprint);
      if (!repeatOf) originals.set(fingerprint, id);
    }
    costs.push({
      toolCallId: id,
      ...(repeatOf ? { repeatOf } : {}),
      tool,
      subject: subjectOf(args),
      characters: whole === 0 && masked > 0 ? line!.length : text,
      sent,
      masked,
      estimatedTokens: whole * countTokensLocally(messageCharacters(message)) + masked * countTokensLocally(line?.length ?? 0),
    });
  }

  const byTool = new Map<string, ToolResultCost[]>();
  for (const cost of costs) {
    const group = byTool.get(cost.tool);
    if (group) group.push(cost);
    else byTool.set(cost.tool, [cost]);
  }
  const sum = (list: ToolResultCost[], key: "characters" | "sent" | "estimatedTokens") => list.reduce((total, c) => total + c[key], 0);
  const tools = [...byTool].map(([tool, list]) => ({
    tool,
    calls: [...list].sort((a, b) => b.estimatedTokens - a.estimatedTokens),
    characters: sum(list, "characters"),
    sent: sum(list, "sent"),
    estimatedTokens: sum(list, "estimatedTokens"),
  }));
  tools.sort((a, b) => b.estimatedTokens - a.estimatedTokens || a.tool.localeCompare(b.tool));
  return { tools, estimatedTokens: sum(costs, "estimatedTokens") };
}

// ------------------------------------------------------------------ parts

/** What a part of a request is, as the Context Usage Report groups them. */
export type ContextCategory = PartCategory | SystemSpan["kind"] | "recalled_memory" | "invoked_skill" | "mcp_definitions" | "mcp_call" | "mcp_result";
export type PartCategory = "system_prompt" | "tool_definitions" | "user_message" | "model_reply" | "tool_result";

/** The wire format a body was read as, recognised from its shape. */
export type Wire = "anthropic-messages" | "openai-completions" | "openai-responses";

/** One part of a request, as read from its rebuilt body. */
export type Part = {
  /** Position in the request, from 0: system prompt, tool definitions, then each input item in order. */
  position: number;
  category: PartCategory;
  /** Characters of the part's JSON, with the provider's cache markers left out. */
  characters: number;
  /** Stable local weight before allocating the provider total. */
  localTokens: number;
  images: number;
  opaque: boolean;
  /** SHA-256 of that JSON. Two parts with the same hash are the same content. */
  hash: string;
  /** Against the part at the same position in the request before: none there, a different hash, or the same. */
  change: "new" | "changed" | "same";
  /** The part in full, readable: its text when it is only text, otherwise its JSON. */
  text: string;
  /**
   * Who put a message part there, when not the developer or the model (ADR-0013): an extension's message,
   * a recall note, a skill, typed text an extension changed, a result an extension changed or a call one
   * blocked. From the record events the rebuild check found the message was rebuilt from.
   */
  source?: string;
  /** What the developer typed, when an extension's `input` handler changed it or a skill was run (ticket 11): the part holds what was sent. */
  typed?: string;
};

type Json = any;

const isObject = (value: Json): value is Record<string, Json> => typeof value === "object" && value !== null && !Array.isArray(value);

/** The value with every `cache_control` key left out: the marker moves from request to request, the content does not. */
function withoutCacheMarks(value: Json): Json {
  if (Array.isArray(value)) return value.map(withoutCacheMarks);
  if (!isObject(value)) return value;
  const out: Record<string, Json> = {};
  for (const [key, inner] of Object.entries(value)) if (key !== "cache_control") out[key] = withoutCacheMarks(inner);
  return out;
}

const TEXT_TYPES = new Set(["text", "input_text", "output_text"]);

/** The text of a value made only of text (a string, or text blocks), or undefined. */
function plainText(value: Json): string | undefined {
  if (typeof value === "string") return value;
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const texts = value.map((block) => (isObject(block) && TEXT_TYPES.has(block.type) && typeof block.text === "string" ? block.text : undefined));
  return texts.every((t) => t !== undefined) ? texts.join("\n") : undefined;
}

/** A readable form of a part: a message's text, a tool result's output, a system prompt's text, or else its JSON. */
function readable(value: Json): string {
  const direct = plainText(value);
  if (direct !== undefined) return direct;
  if (isObject(value)) {
    if (value.type === "function_call_output") return plainText(value.output) ?? JSON.stringify(value.output, null, 2);
    if (value.role === "tool") return plainText(value.content) ?? JSON.stringify(value.content, null, 2);
    const blocks = value.content;
    if (Array.isArray(blocks) && blocks.length === 1 && isObject(blocks[0]) && blocks[0].type === "tool_result") {
      return plainText(blocks[0].content) ?? JSON.stringify(blocks[0].content, null, 2);
    }
    if (!value.tool_calls && value.type !== "function_call") {
      const text = plainText(blocks);
      if (text !== undefined) return text;
    }
  }
  return JSON.stringify(value, null, 2);
}

/** The category of one input item, in any of the three wire formats. */
function categoryOf(item: Json): PartCategory {
  if (!isObject(item)) return "user_message";
  if (item.type === "function_call_output" || item.role === "tool") return "tool_result";
  if (item.type === "function_call" || item.type === "reasoning" || item.role === "assistant") return "model_reply";
  if (item.role === "system" || item.role === "developer") return "system_prompt";
  if (Array.isArray(item.content) && item.content.some((block: Json) => isObject(block) && block.type === "tool_result")) return "tool_result";
  return "user_message";
}

/** The wire format of a request body, from its shape. */
export function wireOf(body: Json): Wire {
  if (Array.isArray(body?.input)) return "openai-responses";
  if (isObject(body) && "system" in body) return "anthropic-messages";
  return "openai-completions";
}

/**
 * A request body's parts, in a fixed order whatever the wire: the system
 * prompt (Anthropic `system`, responses `instructions`), the tool
 * definitions, then each input item (Anthropic and chat completions
 * `messages`, responses `input`). Leading system messages among the input
 * items (chat completions) are the system prompt, so they come first too.
 */
export function bodyParts(body: Json): { category: PartCategory; value: Json; item?: number }[] {
  const parts: { category: PartCategory; value: Json; item?: number }[] = [];
  const system = body?.system ?? body?.instructions;
  if (system !== undefined) parts.push({ category: "system_prompt", value: system });
  const items: Json[] = Array.isArray(body?.input) ? body.input : Array.isArray(body?.messages) ? body.messages : [];
  let first = 0;
  while (first < items.length && categoryOf(items[first]) === "system_prompt") {
    parts.push({ category: "system_prompt", value: items[first], item: first });
    first++;
  }
  if (body?.tools !== undefined) parts.push({ category: "tool_definitions", value: body.tools });
  items.forEach((item, i) => {
    if (i >= first) parts.push({ category: categoryOf(item), value: item, item: i });
  });
  return parts;
}

function typedText(origins: SessionEvent[]) {
  const texts = origins.flatMap(e => e.type === "user_message" && typeof e.typed === "string" ? [e.typed] : []);
  return texts.length ? texts.join("\n") : undefined;
}

export function partText(events: SessionEvent[], index: number, position: number) {
  const rebuilt = verifiedBody(events, index);
  if (!rebuilt.ok) return;
  const part = bodyParts(rebuilt.body)[position];
  if (!part) return;
  const value = withoutCacheMarks(part.value);
  let typed: string | undefined;
  if (part.category === "user_message" && part.item !== undefined) {
    const checked = checkMessagesInBody(events, requestEvents(events).find(e => e.index === index)!.seq, rebuilt.body);
    const seqs = checked.ok && checked.messages.find(m => m.position === part.item)?.events;
    if (seqs) typed = typedText(events.filter(e => seqs.includes(e.seq)));
  }
  return { text: readable(value), hash: sha256(JSON.stringify(value)), typed };
}

export function requestOverview(events: SessionEvent[], index: number) {
  const data = inspectRequest(events, index, true);
  if (!data?.verified) return data;
  const parts = data.parts.map(({ text, typed, breakdown, ...row }) => ({
    ...row, breakdown: breakdown?.map(({ text, ...section }) => section),
  }));
  return { ...data, parts };
}

// Cache counts by content digest without retaining the prompt or tool output.
const counts = new Map<string, number>();
export function localCount(text: string, hash: string): number {
  const cached = counts.get(hash);
  if (cached !== undefined) return cached;
  const tokenizer = require("gpt-tokenizer/encoding/o200k_base") as typeof import("gpt-tokenizer/encoding/o200k_base");
  const count = tokenizer.countTokens(text, { disallowedSpecial: new Set<string>() });
  if (counts.size >= 4096) counts.delete(counts.keys().next().value!);
  counts.set(hash, count);
  return count;
}

function useVocabulary(body: Json): boolean {
  return wireOf(body) !== "anthropic-messages" && /^(gpt-|o[1-9])/i.test(String(body?.model));
}

/** A body's parts measured and hashed, not yet compared. */
function measure(body: Json, overview = false): (Omit<Part, "change"> & { item?: number; weight: number })[] {
  return bodyParts(body).map(({ category, value, item }, position) => {
    const content = withoutCacheMarks(value);
    const json = JSON.stringify(content);
    const hash = sha256(json);
    // Only instructions and user attribution require readable text before expansion.
    const text = !overview || category === "system_prompt" || category === "user_message" ? readable(content) : "";
    const size = category === "tool_definitions" || category === "system_prompt" ? { json, images: 0, opaque: false } : sizedJson(content);
    const source = category === "system_prompt" ? text : size.json;
    const weight = size.images * IMAGE_TOKENS + (useVocabulary(body)
      ? localCount(source, category + hash)
      : characterWeight(size.json.length));
    return { position, category, characters: json.length, hash, text, weight, localTokens: Math.ceil(weight), images: size.images, opaque: size.opaque, ...(item !== undefined ? { item } : {}) };
  });
}

type Unverified = { ok: false; reason: string; expected?: string; actual?: string };

/** The rebuilt, verified body of a request, or why there is none. */
function verifiedBody(events: SessionEvent[], index: number): { ok: true; body: Json; hash: string } | Unverified {
  const rebuilt = rebuildRequest(events, index);
  if (!rebuilt.ok) return rebuilt;
  try {
    return { ok: true, body: JSON.parse(new TextDecoder().decode(rebuilt.bytes)), hash: rebuilt.hash };
  } catch {
    return { ok: false, reason: "the request body is not JSON, so it cannot be split into parts" };
  }
}

// ---------------------------------------------------------------- inspect

/** A part with its share of the request's tokens. */
export type SplitPart = Part & {
  savingsSeqs?: number[];
  /** This part's share of `split.total`, in whole tokens. An estimate, never the provider's own count. */
  estimatedTokens: number;
  /** Wholly inside the cached prefix. */
  cached: boolean;
  /** The cached prefix ends inside this part: some of it was read from cache, the rest not. */
  partlyCached: boolean;
  /** Of `estimatedTokens`, how many were read from cache: all of a cached part, some of a partly cached one, else 0. An estimate. */
  cachedTokens: number;
  /** The tool calls a model reply made, or the one a tool result answers, from the record; absent when none or unknown. */
  calls?: RequestCall[];
  /** Display-only sections partition the wire part's estimated totals. */
  breakdown?: BreakdownPart[];
};

type BreakdownText = { category: ContextCategory; text: string; source?: string };
export type BreakdownPart = BreakdownText & PartCache & { estimatedTokens: number };

/**
 * Where the cached prefix ended. With `reported: false` the provider did not
 * say how many tokens came from cache, which is not the same as none.
 */
export type CachedPrefix =
  | {
      reported: true;
      cachedReadTokens: number;
      /** How many leading parts the prefix covers whole; 0 when none. */
      parts: number;
      /** Position of the last part wholly in the prefix, or null when there is none. */
      endsAfter: number | null;
      /**
       * The part the prefix ends inside, with its estimated cached tokens;
       * null when it ends on a part boundary (the provider caches in blocks,
       * so it rarely does).
       */
      endsInside: { position: number; cachedTokens: number } | null;
      /**
       * This request read fewer tokens from cache than the request before:
       * something broke the cache. Judged on the provider's cached-token
       * counts, never on the parts of two estimated splits.
       */
      shorterThanBefore: boolean;
      /** The request before's cached-read tokens, when it reported its cache. */
      cachedReadTokensBefore?: number;
      /** Why the cache broke, when it did and an earlier answered request could be rebuilt to compare with. */
      cause?: CacheMissCause;
    }
  | { reported: false; label: string };

/**
 * Why a request read less from cache than the answered request before it:
 * where its prefix first differs from that request's (`prefixChange`), or,
 * with nothing changed, that the provider no longer held the cache.
 */
export type CacheMissCause = {
  /** The request compared with. */
  against: number;
  /** What changed first: "model", "tools", "system", "message", a recorded masking batch ("masked", ADR-0020), a recorded history summary ("summarised", ADR-0028), or "nothing". */
  what: "model" | "tools" | "system" | "message" | "masked" | "summarised" | "nothing";
  /** For a changed message that is still sent: its part in this request. */
  part?: number;
  /** Milliseconds from that request's answer to this request, when the record has both times. */
  idleMs?: number;
  /** The cause in a sentence. */
  text: string;
};

const PART_WORDS: Record<PartCategory, string> = {
  system_prompt: "system prompt",
  tool_definitions: "tool definitions",
  user_message: "user message",
  model_reply: "model reply",
  tool_result: "tool result",
};

const idleWords = (ms: number) => (ms < 90_000 ? `${Math.round(ms / 1000)} seconds` : `${Math.round(ms / 60_000)} minutes`);

/**
 * The cause of a cache miss, from the two request bodies. `parts` are this
 * request's (a changed message is named with its part); `idleMs` is the time
 * between the earlier request's answer and this request, when known.
 */
export function cacheMissCause(before: Json, after: Json, against: number, parts: { position: number; category: PartCategory; item?: number }[] = [], idleMs?: number): CacheMissCause {
  const change = prefixChangeAt(before, after);
  const idle = idleMs !== undefined ? { idleMs } : {};
  if (change === null) {
    const waited = idleMs !== undefined ? ` ${idleWords(idleMs)} passed between the two requests.` : "";
    return { against, what: "nothing", ...idle, text: `Nothing in the prefix changed against request ${against}. The provider may have expired or evicted the cache, or the prefix may be too short to cache.${waited}` };
  }
  if (change.what !== "message") {
    const why = change.what === "model" ? " A model keeps its own cache, so a switch starts over." : " The provider caches them before every message, so nothing after them could be read.";
    return { against, what: change.what, ...idle, text: `What changed first against request ${against}: ${change.text}.${why}` };
  }
  const part = change.gone ? undefined : parts.find((p) => p.item === change.item);
  const named = part ? `${change.text}, part ${part.position} (${PART_WORDS[part.category]})` : change.text;
  return { against, what: "message", ...(part ? { part: part.position } : {}), ...idle, text: `What changed first against request ${against}: ${named}. The cache holds only what comes before it.` };
}

/** How the parts' token figures were made (the Estimated Split, GLOSSARY). */
export type Split = {
  estimated: true;
  /**
   * `reported`: the response's reported input total (input + cached-read +
   * cache-write) shared according to local weights. `counted_locally`:
   * no usage was reported, so each part is counted locally (by tokenizer or length) and the total is their sum.
   */
  basis: "reported" | "counted_locally";
  total: number;
  /** A label to show beside the figures. */
  label: string;
};

/** What the response to the request reported. */
export type ResponseUsage = {
  /** As reported; all zero when the response carried no usage. */
  tokens: Tokens;
  stopReason?: string;
  errorMessage?: string;
};

export type Inspection = RequestSummary &
  (
    | {
        verified: true;
        hash: string;
        /** The statement `qm request` prints for this request. */
        verification: string;
        /** The rebuild check's (ADR-0013), as `qm request` prints it beside `verification`: whether the record's message events explain the messages sent. */
        rebuildCheck: { ok: boolean; statement: string };
        wire: Wire;
        parts: SplitPart[];
        split: Split;
        /** Null when nothing answered the request. */
        response: ResponseUsage | null;
        cache: CachedPrefix;
        /** Where the system prompt and tool descriptions came from; null in records older than prompt files. */
        promptSources: PromptSources | null;
      }
    | { verified: false; reason: string; expected?: string; actual?: string }
  );

const tokensOf = (usage: Record<string, unknown> | undefined): Tokens => ({
  input: Number(usage?.input ?? 0),
  output: Number(usage?.output ?? 0),
  cacheRead: Number(usage?.cacheRead ?? 0),
  cacheWrite: Number(usage?.cacheWrite ?? 0),
});

/**
 * `total` shared out over `weights` in proportion, in whole numbers that add
 * up to `total` exactly (largest remainder first).
 */
export function shareOut(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum === 0) return weights.map(() => 0);
  const exact = weights.map((w) => (total * w) / sum);
  const shares = exact.map(Math.floor);
  let left = total - shares.reduce((a, b) => a + b, 0);
  const order = exact.map((x, i) => [x - Math.floor(x), i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (const [, i] of order) {
    if (left <= 0) break;
    shares[i]! += 1;
    left -= 1;
  }
  return shares;
}

/** The Estimated Split of a request's parts, from the response's reported tokens. */
function splitTokens(measured: ReturnType<typeof measure>, reported: Tokens | undefined, method: string): { parts: (Omit<ReturnType<typeof measure>[number], "weight"> & { estimatedTokens: number })[]; split: Split } {
  const weights = measured.map(part => part.weight);
  const total = reported ? reported.input + reported.cacheRead + reported.cacheWrite : 0;
  if (total > 0) {
    const shares = shareOut(total, weights.some(w => w > 0) ? weights : weights.map(() => 1));
    return {
      parts: measured.map(({ weight, ...part }, i) => ({ ...part, estimatedTokens: shares[i]! })),
      split: { estimated: true, basis: "reported", total, label: "estimated split of the provider's reported input total using " + method },
    };
  }
  const local = measured.map(({ weight, ...part }) => ({ ...part, estimatedTokens: part.localTokens }));
  return {
    parts: local,
    split: {
      estimated: true,
      basis: "counted_locally",
      total: local.reduce((sum, p) => sum + p.estimatedTokens, 0),
      label: "estimated, counted locally using " + method + " (no reported input)",
    },
  };
}

/**
 * Each part's estimated tokens read from cache: the reported cached-read
 * tokens laid over the parts' estimated tokens from the start. Leading parts
 * that fit are cached whole; the part where the count runs out is cached in
 * part; the parts after it not at all.
 */
function cachedTokensByPart(parts: { estimatedTokens: number }[], cachedReadTokens: number): PartCache[] {
  let left = cachedReadTokens;
  return parts.map((part) => {
    const reached = left > 0;
    const tokens = Math.min(part.estimatedTokens, Math.max(0, left));
    left -= part.estimatedTokens;
    return { cached: reached && tokens === part.estimatedTokens, partlyCached: reached && tokens < part.estimatedTokens, cachedTokens: tokens };
  });
}

type PartCache = Pick<SplitPart, "cached" | "partlyCached" | "cachedTokens">;

/** One request analysed on its own, before comparing it with the request before. */
type Analysis =
  | { ok: true; hash: string; wire: Wire; parts: (Omit<SplitPart, "change" | "cached" | "partlyCached" | "cachedTokens"> & { item?: number })[]; split: Split; response: ResponseUsage | null; cacheReported: boolean; cache: PartCache[]; cachedReadTokens: number; body: Json }
  | Unverified;

function analyse(events: SessionEvent[], place: Placement, overview = false): Analysis {
  const rebuilt = verifiedBody(events, place.index);
  if (!rebuilt.ok) return rebuilt;
  const message = place.response;
  const response: ResponseUsage | null = message
    ? {
        tokens: tokensOf(message.usage),
        ...(typeof message.stopReason === "string" ? { stopReason: message.stopReason } : {}),
        ...(typeof message.errorMessage === "string" ? { errorMessage: message.errorMessage } : {}),
      }
    : null;
  const measured = measure(rebuilt.body, overview);
  const method = (useVocabulary(rebuilt.body) ? "o200k_base as a proxy" : "character length") +
    (measured.some(p => p.images) ? ` with an allowance of ${IMAGE_TOKENS} tokens per image` : "") +
    (measured.some(p => p.opaque) ? " (opaque signatures excluded)" : "");
  const { parts, split } = splitTokens(measured, response?.tokens, method);
  // The cache is reported when the response carried usage and its turn did
  // not note a response without a cached-token count (see TurnUsage.cacheReported).
  const cacheReported = split.basis === "reported" && place.cacheReported;
  const cachedReadTokens = cacheReported ? response!.tokens.cacheRead : 0;
  const cache = cachedTokensByPart(parts, cachedReadTokens);
  return { ok: true, hash: rebuilt.hash, wire: wireOf(rebuilt.body), parts, split, response, cacheReported, cache, cachedReadTokens, body: rebuilt.body };
}

function provenanceOf(start: SessionEvent | undefined) {
  const provenance = start?.promptProvenance;
  return isObject(provenance) && provenance.version === 1 ? provenance : undefined;
}

function hasMcp(provenance: ReturnType<typeof provenanceOf>): boolean {
  return Array.isArray(provenance?.mcp) && provenance.mcp.length > 0;
}

function mcpRegistrations(provenance: ReturnType<typeof provenanceOf>): Map<string, string> {
  const mcp = new Map<string, string>();
  if (Array.isArray(provenance?.mcp)) for (const entry of provenance.mcp) {
    if (isObject(entry) && typeof entry.name === "string" && typeof entry.server === "string" && entry.server) mcp.set(entry.name, entry.server);
  }
  return mcp;
}

const hasUserAttribution = (event: SessionEvent) => event.type === "user_message" && (event.by === "memory" || event.skill !== undefined);

/** Optional attribution for verified bytes. Missing or inconsistent evidence leaves the wire part intact. */
function withBreakdown(events: SessionEvent[], before: number, analysis: Extract<Analysis, { ok: true }>, checked: MessageCheck | undefined,
  indexes?: { bySeq: Map<number, SessionEvent>; positions: Map<number, ExplainedMessage> }, refreshes = events): (Omit<SplitPart, "change"> & { item?: number })[] {
  const start = events.find(e => e.type === "session_start" && e.seq < before);
  const provenance = provenanceOf(start);
  const aligned = checked?.ok && checked.messages.some(item => item.tools);
  const attributed = checked?.ok && events.some(e => e.seq < before && hasUserAttribution(e));
  if (!Array.isArray(provenance?.system) && !hasMcp(provenance) && !attributed) {
    return analysis.parts.map((part, i) => ({ ...part, ...analysis.cache[i]! }));
  }
  const wire = bodyParts(analysis.body);
  const bySeq = indexes?.bySeq ?? new Map(aligned || attributed ? events.filter(e => e.seq < before).map(e => [e.seq, e] as const) : []);
  const explained = indexes?.positions ?? new Map((aligned || attributed) && checked?.ok ? checked.messages.map(m => [m.position, m] as const) : []);
  const mcp = mcpRegistrations(provenance);
  const tools = toolBreakdown(analysis, start, mcp);
  const resident = new Set(tools?.filter(tool => tool.category === "mcp_definitions").map(tool => tool.name));
  // A continuation keeps the wire definitions, but reloads extension implementations and deferred schemas.
  const resumedAt = events.find(e => e.type === "session_resumed")?.seq ?? Infinity;
  const lookup = new Set(Array.isArray(start?.lookup) ? start.lookup : []);
  const calls = new Map<string, SessionEvent | undefined>();
  if (aligned && mcp.size > 0) for (const event of bySeq.values()) {
    if (event.seq >= before || event.type !== "tool_call" || typeof event.toolCallId !== "string") continue;
    // Never select one of several dispatches that reused a full record ID.
    calls.set(event.toolCallId, calls.has(event.toolCallId) ? undefined : event);
  }
  const origin = (tool: NonNullable<ExplainedMessage["tools"]>[number], reply: boolean): string | undefined => {
    if (!tool || tool.seq >= resumedAt) return undefined;
    const call = calls.get(tool.toolCallId);
    if (!call || call.seq >= resumedAt || (reply ? call.seq <= tool.seq : call.seq >= tool.seq)) return undefined;
    const name = call.name === "use_tool" && typeof call.inner === "string" && lookup.has(call.inner)
      ? call.inner : typeof call.name === "string" && resident.has(call.name) ? call.name : undefined;
    const server = name ? mcp.get(name) : undefined;
    if (!server || reply) return server;
    const result = bySeq.get(tool.seq);
    // The built-in bridge supplies details.server only after returning server content. A local
    // denial, dispatch error, or extension rewrite is not server content, regardless of the call's name.
    return result?.type === "tool_result" && result.changedBy === undefined && isObject(result.message) &&
      result.message.toolName === call.name && result.message.details?.server === server ? server : undefined;
  };
  return analysis.parts.map((part, i) => {
    const cache = analysis.cache[i]!;
    let texts: BreakdownText[] | undefined;
    if (part.category === "system_prompt") {
      const refresh = refreshes.findLast(e => e.seq < before && e.type === "skills_refreshed");
      texts = systemBreakdown(wire[i]!.value, refresh?.systemPrompt ?? start?.systemPrompt, refresh?.systemSpans ?? provenance?.system);
    } else if (part.category === "tool_definitions") {
      texts = tools?.map(({ name: _name, ...tool }) => tool);
    } else if (part.category === "user_message" && part.item !== undefined) {
      const seqs = explained.get(part.item)?.events;
      const event = seqs?.length === 1 ? bySeq.get(seqs[0]!) : undefined;
      const skill = event?.skill;
      if (event?.type === "user_message" && event.by === "memory") {
        texts = [{ category: "recalled_memory", text: part.text }];
      } else if (event?.type === "user_message" && event.by === undefined && typeof event.typed === "string" &&
          isObject(skill) && typeof skill.name === "string" && typeof skill.source === "string" && typeof skill.hash === "string") {
        // The unit is the sent expansion, including any arguments, not SKILL.md in isolation.
        texts = [{ category: "invoked_skill", text: part.text, source: skill.source }];
      }
    }
    if (mcp.size && aligned && part.item !== undefined && (part.category === "model_reply" || part.category === "tool_result")) {
      const slots = explained.get(part.item)?.tools;
      if (slots) texts = mcpConversation(wire[i]!.value, part, slots, origin, bySeq, mcp, lookup);
    }
    if (!texts?.length) return { ...part, ...cache };
    const shares = shareOut(part.estimatedTokens, texts.map(section => Math.max(1, section.text.length)));
    const breakdown: (BreakdownText & { estimatedTokens: number })[] = [];
    texts.forEach((section, j) => {
      const previous = breakdown.at(-1);
      if (previous && previous.category === section.category && previous.source === section.source) {
        previous.text += part.category === "system_prompt" ? section.text : "\n" + section.text;
        previous.estimatedTokens += shares[j]!;
      } else breakdown.push({ ...section, estimatedTokens: shares[j]! });
    });
    const sectionCache = cachedTokensByPart(breakdown, cache.cachedTokens);
    return { ...part, ...cache, breakdown: breakdown.map((section, j) => ({ ...section, ...sectionCache[j]! })) };
  });
}

/** The wire may include provider-supplied system blocks. Require one exact, unambiguous match. */
function systemBreakdown(raw: Json, recorded: unknown, spans: unknown): BreakdownText[] | undefined {
  if (typeof recorded !== "string" || !recorded || !Array.isArray(spans)) return undefined;
  const value = isObject(raw) ? raw.content : raw;
  const blocks = typeof value === "string" ? [value] : Array.isArray(value) && value.every(block => isObject(block) && TEXT_TYPES.has(block.type) && typeof block.text === "string")
    ? value.map(block => block.text as string) : [];
  if (blocks.filter(text => text === recorded).length !== 1) return undefined;
  if (!validSystemSpans(recorded, spans)) return undefined;
  const sections: BreakdownText[] = spans.map(s => ({ category: s.kind, text: recorded.slice(s.start, s.end), source: s.source }));
  return blocks.flatMap(text => text === recorded ? sections : [{ category: "system_prompt", text }]);
}

/** Only tools whose exact definition is present on the wire count. A lookup name is not a schema. */
function toolBreakdown(analysis: Extract<Analysis, { ok: true }>, start: SessionEvent | undefined, mcp: Map<string, string>) {
  const sent = analysis.body?.tools;
  if (mcp.size === 0 || !Array.isArray(sent) || !Array.isArray(start?.tools)) return undefined;
  const definitions = new Map(start.tools.filter(isObject).map(tool => [tool.name, tool]));
  const tools: (BreakdownText & { name?: string })[] = sent.map(tool => {
    const value = withoutCacheMarks(tool);
    const fn = value?.function ?? value;
    const definition = definitions.get(fn?.name);
    const server = mcp.get(fn?.name);
    const schema = definition?.parameters;
    // Anthropic sends only properties and required; OpenAI sends the schema as recorded.
    const expected = analysis.wire === "anthropic-messages" && isObject(schema)
      ? { type: "object", properties: schema.properties ?? {}, required: schema.required ?? [] } : schema;
    const match = !!server && !!definition && definition.description === fn.description && isObject(expected) &&
      JSON.stringify(fn.input_schema ?? fn.parameters) === JSON.stringify(expected);
    return { category: match ? "mcp_definitions" : "tool_definitions", text: JSON.stringify(value), ...(match ? { source: server, name: fn.name as string } : {}) };
  });
  return tools.some(tool => tool.category === "mcp_definitions") ? tools : undefined;
}

/** Keep conversation text and non-MCP calls/results in their original categories. */
function mcpConversation(
  raw: Json, part: Pick<Part, "category">, slots: NonNullable<ExplainedMessage["tools"]>,
  origin: (tool: (typeof slots)[number], reply: boolean) => string | undefined,
  bySeq: Map<number, SessionEvent>, mcp: Map<string, string>, lookup: Set<unknown>,
): BreakdownText[] | undefined {
  const reply = part.category === "model_reply";
  let slot = 0;
  const attributed = (value: Json, isTool = false): BreakdownText[] => {
    // Match by block position from the checked messages, not by provider IDs (Responses drops |item_id).
    const matched = isTool ? slots[slot++] : undefined;
    // A recorded mask sends a harness reference, not MCP content or lookup definitions.
    const tool = matched?.masked ? undefined : matched;
    const content = value?.content ?? value?.output;
    const exact = typeof content === "string" ? content : Array.isArray(content) && content.length === 1 && TEXT_TYPES.has(content[0]?.type) ? content[0].text : undefined;
    if (!reply && tool && typeof exact === "string") {
      const definitions = lookupBreakdown(exact, bySeq.get(tool.seq), mcp, lookup);
      if (definitions) return definitions;
    }
    const source = origin(tool, reply);
    return [{ category: source ? (reply ? "mcp_call" : "mcp_result") : part.category, text: readable(withoutCacheMarks(value)), ...(source ? { source } : {}) }];
  };
  let pieces: BreakdownText[];
  if (raw?.type === "function_call" || raw?.type === "function_call_output" || raw?.role === "tool") {
    pieces = attributed(raw, true);
  } else if (Array.isArray(raw?.tool_calls)) {
    const { tool_calls, ...rest } = raw;
    pieces = [ ...(rest.content || rest.reasoning_content ? attributed(rest) : []),
      ...tool_calls.flatMap((call: Json) => attributed(call, true)) ];
  } else if (Array.isArray(raw?.content)) {
    pieces = raw.content.flatMap((block: Json) => attributed(block, block?.type === "tool_use" || block?.type === "tool_result"));
  } else return undefined;
  return pieces.some(section => section.source) ? pieces : undefined;
}

/** Attribute only schema-bearing matches in a verbatim, unmodified tool_search result. */
function lookupBreakdown(text: string, event: SessionEvent | undefined, mcp: Map<string, string>, lookup: Set<unknown>): BreakdownText[] | undefined {
  const message = event?.message;
  if (!isObject(message) || message.toolName !== "tool_search" || event?.changedBy !== undefined ||
      !Array.isArray(message.content) || message.content.length !== 1 || message.content[0]?.type !== "text" || message.content[0].text !== text) return undefined;
  const info = message.details?.lookupDefinitions;
  if (!isObject(info) || info.version !== 1 || !Array.isArray(info.definitions)) return undefined;
  const sections: BreakdownText[] = [];
  let end = 0;
  let previousEnd = 0;
  for (const def of info.definitions) {
    if (!isObject(def) || !Number.isInteger(def.start) || !Number.isInteger(def.end) || def.start < previousEnd || def.end <= def.start || def.end > text.length) return undefined;
    previousEnd = def.end;
    const source = lookup.has(def.name) ? mcp.get(def.name) : undefined;
    if (source && source === def.source) {
      if (def.start > end) sections.push({ category: "tool_result", text: text.slice(end, def.start) });
      sections.push({ category: "mcp_definitions", text: text.slice(def.start, def.end), source });
      end = def.end;
    }
  }
  if (!sections.length) return undefined;
  if (end < text.length) sections.push({ category: "tool_result", text: text.slice(end) });
  return sections;
}

/**
 * Request `index` (from 1) of a session, taken apart; undefined when the
 * session sent no such request. The request is rebuilt from the record and
 * checked against the hash of the bytes sent; when that fails the answer
 * says why and carries no parts.
 */
export function inspectRequest(events: SessionEvent[], index: number, overview = false): Inspection | undefined {
  const all = placements(events);
  const at = all.findIndex((p) => p.index === index);
  const place = all[at];
  if (!place) return undefined;
  // Match summarise's previous successful usage without formatting every other reply.
  let prior: RequestSummary["tokens"] = null;
  for (let i = at - 1; i >= 0 && !prior; i--) {
    prior = priorUsage(all[i]!);
  }
  const summary = summaryOf(place, prior);
  const analysis = analyse(events, place, overview);
  if (!analysis.ok) {
    const { ok: _, ...why } = analysis;
    return { ...summary, verified: false, ...why };
  }

  // Avoid holding both requests' temporary JSON strings during comparison.
  if (overview && Number(place.event.byteLength) > LARGE_REQUEST_BYTES) Bun.gc(true);
  const beforePlace = all.find((p) => p.index === index - 1);
  const before = beforePlace ? analyse(events, beforePlace, true) : undefined;
  const previous = before?.ok ? before.parts : [];
  // Which record events each message was rebuilt from (ADR-0013), for the parts' sources.
  const checked = checkMessagesInBody(events, place.event.seq, analysis.body, hasMcp(provenanceOf(events.find(e => e.type === "session_start"))));
  const handoff = handoffMessage(events);
  // Keep first-match semantics even when a provider reuses a call ID.
  const positions = new Map<number, ExplainedMessage>();
  const bySeq = new Map<number, SessionEvent>();
  const callsById = new Map<unknown, SessionEvent>();
  const blockedById = new Map<unknown, SessionEvent>();
  if (checked.ok) {
    for (const m of checked.messages) {
      if (!positions.has(m.position)) positions.set(m.position, m);
    }
    for (const e of events) {
      if (!bySeq.has(e.seq)) bySeq.set(e.seq, e);
      if (e.type === "tool_call" && !callsById.has(e.toolCallId)) callsById.set(e.toolCallId, e);
      if (e.type === "permission" && e.how === "extension" && !blockedById.has(e.toolCallId)) blockedById.set(e.toolCallId, e);
    }
  }
  // The tool calls a part made (a reply's) or answers (a result's), from the record's `tool_call` events.
  const callById = (id: unknown): RequestCall | undefined => {
    const call = callsById.get(id);
    if (!call) return undefined;
    const via = typeof call.inner === "string";
    return { name: via ? (call.inner as string) : String(call.name), arguments: shortened(via ? (call.arguments as { arguments?: unknown } | undefined)?.arguments : call.arguments) };
  };
  const callsOf = (origins: SessionEvent[]) => {
    const calls = origins.flatMap((event): RequestCall[] => {
      if (event?.type === "tool_result") {
        const call = callById((event.message as { toolCallId?: unknown } | undefined)?.toolCallId);
        return call ? [call] : [];
      }
      if (event?.type === "assistant_message") {
        const content = (event.message as { content?: unknown } | undefined)?.content;
        return (Array.isArray(content) ? content : []).flatMap((part: any) => {
          const call = part?.type === "toolCall" ? callById(part.id) : undefined;
          return call ? [call] : [];
        });
      }
      return [];
    });
    return calls.length > 0 ? calls : undefined;
  };
  const parts: SplitPart[] = withBreakdown(events, place.event.seq, analysis, checked, { bySeq, positions }).map(({ item, ...part }) => {
    const old = previous[part.position];
    const seqs = item === undefined ? [] : positions.get(item)?.events ?? [];
    const origins = seqs.flatMap(seq => bySeq.get(seq) ?? []);
    const labels = origins.flatMap(event => sourceLabels(blockedById, event, handoff));
    const source = [...new Set(labels)].join("; ");
    const typed = overview ? undefined : typedText(origins);
    const calls = callsOf(origins);
    // Copilot may also cite a result on a separate user message carrying its images.
    const savingsSeqs = origins.filter(e => (part.category === "tool_result" && e.type === "tool_result") ||
      e.type === "history_summarised").map(e => e.seq);
    return { ...part, ...(savingsSeqs.length ? { savingsSeqs } : {}), ...(source ? { source } : {}), ...(typed !== undefined ? { typed } : {}), ...(calls ? { calls } : {}), change: !old ? "new" : old.hash === part.hash ? "same" : "changed", ...analysis.cache[part.position]! };
  });
  const rebuildCheck = checked.ok
    ? { ok: true, statement: rebuiltStatement(index, checked.messages.length) }
    : { ok: false, statement: rebuildFailedStatement(index, sessionIdOf(events), checked.reason) };
  const whole = parts.findIndex((p) => !p.cached);
  const prefix = whole === -1 ? parts.length : whole;
  const inside = parts.find((p) => p.partlyCached);

  let cache: CachedPrefix;
  if (!analysis.cacheReported) {
    cache = { reported: false, label: "cached tokens not reported" };
  } else {
    const cachedReadTokensBefore = before?.ok && before.cacheReported ? before.cachedReadTokens : undefined;
    const shorter = cachedReadTokensBefore !== undefined && analysis.cachedReadTokens < cachedReadTokensBefore;
    // The request the miss is judged against: the nearest earlier one that was answered (as `cacheMiss` judges it).
    let cause: CacheMissCause | undefined;
    if (shorter || summary.cacheMiss) {
      const earlier = all.filter((p) => p.index < index && !p.failed && !p.interruption && p.response).at(-1);
      const compared = earlier ? (earlier.index === index - 1 ? before : analyse(events, earlier, true)) : undefined;
      if (earlier && compared?.ok) {
        const idleMs = earlier.responseTime ? Date.parse(String(place.event.time)) - Date.parse(earlier.responseTime) : NaN;
        cause = cacheMissCause(compared.body, analysis.body, earlier.index, analysis.parts, Number.isFinite(idleMs) && idleMs >= 0 ? idleMs : undefined);
        // A changed message after a masking batch recorded between the two requests is that batch's doing.
        const batches = events.filter((e) => e.type === "context_masked" && e.rule !== "repeat" && e.seq > earlier.event.seq && e.seq < place.event.seq);
        const masked = batches.reduce((sum, e) => sum + (Array.isArray(e.toolCallIds) ? e.toolCallIds.length : 0), 0);
        if (cause.what === "message" && masked > 0) {
          const from = cause.part !== undefined ? `, from part ${cause.part} on` : "";
          cause = { ...cause, what: "masked", text: `What changed first against request ${earlier.index}: a masking batch sent ${masked} old tool output${masked === 1 ? "" : "s"} as references${from}. The cache holds only what comes before it, and later requests reuse the shorter prefix.` };
        }
        // Likewise a history summary (ADR-0028): it replaces the conversation from its first message, so it changes the first message.
        const summarised = events.filter((e) => e.type === "history_summarised" && e.seq > earlier.event.seq && e.seq < place.event.seq).at(-1);
        if ((cause.what === "message" || cause.what === "masked") && summarised) {
          const n = Number((summarised.range as { messages?: unknown } | undefined)?.messages ?? 0);
          const from = cause.part !== undefined ? `, from part ${cause.part} on` : "";
          cause = { ...cause, what: "summarised", text: `What changed first against request ${earlier.index}: a history summary sent the conversation's first ${n.toLocaleString("en-US")} messages as one${from}. The cache holds only what comes before it, and later requests reuse the shorter prefix.` };
        }
      }
    }
    cache = {
      reported: true,
      cachedReadTokens: analysis.cachedReadTokens,
      parts: prefix,
      endsAfter: prefix > 0 ? prefix - 1 : null,
      endsInside: inside ? { position: inside.position, cachedTokens: inside.cachedTokens } : null,
      shorterThanBefore: shorter,
      ...(cachedReadTokensBefore !== undefined ? { cachedReadTokensBefore } : {}),
      ...(cause ? { cause } : {}),
    };
  }
  const { hash, wire, split, response } = analysis;
  const verification = verifiedStatement(index, all.length, sessionIdOf(events), hash, Number(place.event.byteLength));
  return { ...summary, verified: true, hash, verification, rebuildCheck, wire, parts, split, response, cache, promptSources: promptSourcesOf(events) };
}

/**
 * What a record message event says of its source (ticket 11): whose a user message is (the developer's
 * own is "you"), who changed a result, who blocked the call it answers.
 */
function sourceLabels(blockedById: ReadonlyMap<unknown, SessionEvent>, event: SessionEvent, handoff: HandoffMessage | undefined): string[] {
  if (event.type === "user_message") return [messageSource(event, handoff).label ?? "you"];
  if (event.type !== "tool_result") return [];
  const labels: string[] = [];
  const changedBy = event.changedBy;
  if (Array.isArray(changedBy) && changedBy.length > 0) labels.push(`result changed by ${changedBy.join(", ")}`);
  const callId = (event.message as { toolCallId?: unknown } | undefined)?.toolCallId;
  const blocked = blockedById.get(callId);
  if (blocked) labels.push(`call blocked by ${String(blocked.by)}`);
  return labels;
}

/**
 * Where a session's texts came from, as its `session_start` records them
 * (ADR-0012): each prompt file by name (its path, or `builtin`), the
 * `APPEND_SYSTEM.md` files added, and the instruction files in prompt order.
 */
export type PromptSources = { prompts: Record<string, string>; appendSystem: string[]; instructionFiles: string[] };

export function promptSourcesOf(events: SessionEvent[]): PromptSources | null {
  const start = events.find((e) => e.type === "session_start");
  const prompts = start?.prompts;
  if (typeof prompts !== "object" || prompts === null) return null;
  const strings = (value: unknown) => (Array.isArray(value) ? value.map(String) : []);
  return {
    prompts: Object.fromEntries(Object.entries(prompts).map(([name, source]) => [name, String(source)])),
    appendSystem: strings(start!.appendSystem),
    instructionFiles: strings(start!.instructionFiles),
  };
}

const sessionIdOf = (events: SessionEvent[]) => String(events.find((e) => e.type === "session_start")?.sessionId ?? "?");

/**
 * The raw bytes of request `index` as sent, rebuilt and verified, with the
 * statement `qm request` prints; or, when verification fails, the failure
 * statement and no bytes. Undefined when the session sent no such request.
 */
export function rawRequest(
  events: SessionEvent[],
  index: number,
): { ok: true; bytes: Uint8Array; statement: string; rebuildCheck: { ok: boolean; statement: string } } | { ok: false; statement: string; expected?: string; actual?: string } | undefined {
  const count = requestEvents(events).length;
  if (!requestEvents(events).some((e) => e.index === index)) return undefined;
  const rebuilt = rebuildRequest(events, index);
  const sessionId = sessionIdOf(events);
  if (!rebuilt.ok) {
    return {
      ok: false,
      statement: failedStatement(index, sessionId, rebuilt.reason),
      ...(rebuilt.expected ? { expected: rebuilt.expected } : {}),
      ...(rebuilt.actual ? { actual: rebuilt.actual } : {}),
    };
  }
  // Beside the hash, the rebuild check (ADR-0013): whether the record's message events explain the messages sent.
  const checked = checkMessages(events, index);
  const rebuildCheck = checked.ok
    ? { ok: true, statement: rebuiltStatement(index, checked.messages.length) }
    : { ok: false, statement: rebuildFailedStatement(index, sessionId, checked.reason) };
  return { ok: true, bytes: rebuilt.bytes, statement: verifiedStatement(index, count, sessionId, rebuilt.hash, rebuilt.bytes.length), rebuildCheck };
}
