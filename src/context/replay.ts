import type { AgentToolResult } from "@mariozechner/pi-agent-core";
import type { SessionEvent } from "../record.ts";
import { checkRecord } from "../rebuild-check.ts";
import { rebuildRequest, requestEvents } from "../requests.ts";
import { DEFAULT_TOOL_OUTPUT_CAP } from "../tools/cap.ts";
import type { OutputStore } from "./output-store.ts";
import { choose, textOf, type PreviewInput } from "./preview.ts";
import { applyMasks, chooseBatch, maskItems, masksInForce, type Masking } from "./masking.ts";
import { chooseSummary, isMessageEvent, summaryMessage, type Summary, type Summarising } from "./summary.ts";

/**
 * Replay (milestone seven): what a recorded session would have sent with other
 * context rules, worked out from the record and the Output Store alone. No
 * tool runs and no provider is asked.
 *
 * Each tool result's stored full text is put through the given rules; the
 * difference from what was recorded is carried into every later request.
 * Sizes are estimates, a quarter of the characters (marked "≈" wherever they
 * are shown), starting from each request's recorded byte length.
 *
 * It also checks the record: every request rebuilds byte for byte and passes
 * the rebuild check, and the recorded rules reproduce every stored result.
 * That check is what makes a saving measured here trustworthy.
 */

type Content = AgentToolResult<unknown>["content"];

export type ReplayOptions = {
  /** The preview rules to replay with, in order; the recorded ones when left out. */
  preview?: readonly string[];
  /** Masking (ADR-0020) to replay with, on top of any the session recorded; none when left out. */
  masking?: Masking;
  /** History summaries (ADR-0028) to replay with; none when left out. Not with `masking`, and not on a session that recorded summaries. */
  summarising?: Summarising;
};

/** What history summaries would have done to a recorded session: each summary, and why none could be judged. */
export type ReplayedSummaries = {
  contextShare: number;
  keep: number;
  /** As masking's: the context limit, or null when the record has none. */
  limit: number | null;
  /** Each summary, in order: the request it came before, the messages it covered from the first, the tokens it took off that request. Each breaks the cache once. */
  batches: { beforeRequest: number; messages: number; savedTokens: number }[];
};

/** What masking would have done to a recorded session: each batch, and why none could be judged. */
export type ReplayedMasking = {
  contextShare: number;
  keep: number;
  /** The context limit the session started with, or its first turn was measured against; null when its record has neither, so no batch can be judged. */
  limit: number | null;
  /** Each batch, in order: the request it came before, the results masked, the tokens it took off that request. Each breaks the cache once. */
  batches: { beforeRequest: number; masked: number; savedTokens: number }[];
};

export type ReplayedRequest = { index: number; recordedTokens: number; tokens: number };

export type Replay = {
  sessionId: string;
  recordedRules: string[];
  rules: string[];
  requests: ReplayedRequest[];
  total: { recordedTokens: number; tokens: number };
  /** Tool results put through the rules, and those that could not be: no stored output (a record from before the store, or its outputs gone). */
  results: { replayed: number; missing: number };
  verification: {
    /** Requests that do not rebuild to the bytes sent, or whose messages the record does not explain. */
    requestFailures: { index: number; reason: string }[];
    /** Tool results the recorded rules, run again, do not reproduce. */
    notReproduced: string[];
  };
  /** Present when masking was asked for. */
  masking?: ReplayedMasking;
  /** Present when history summaries were asked for. */
  summaries?: ReplayedSummaries;
};

const estimate = (chars: number) => Math.round(chars / 4);

/** What `rules` would show the model of one recorded result, from its stored full text; undefined when it cannot be known. */
export function shownWith(event: SessionEvent, args: unknown, cap: number, store: OutputStore, rules: readonly string[]): Content | undefined {
  const message = event.message as { content: Content; isError?: boolean; toolName?: string; details?: any };
  const shown = message.details?.shown;
  if (!shown || typeof shown.sha256 !== "string") return undefined;
  const full = store.get(shown.sha256);
  if (full === undefined) return undefined;
  const others = message.content.filter((block) => block.type !== "text");
  const input: PreviewInput = {
    content: [{ type: "text", text: full }, ...others],
    isError: message.isError === true,
    details: message.details,
    toolName: String(message.toolName ?? ""),
    args,
    cap,
    // The path the model was given, when the record has it: the store may have moved since.
    stored: { sha256: shown.sha256, chars: full.length, path: typeof shown.path === "string" ? shown.path : store.pathOf(shown.sha256) },
  };
  return choose(input, rules).content;
}

export function replay(events: readonly SessionEvent[], store: OutputStore, options: ReplayOptions = {}): Replay {
  const start = events.find((event) => event.type === "session_start");
  if (!start) throw new Error("the record has no session_start");
  if (options.summarising && options.masking) throw new Error("history summaries and masking are replayed one at a time");
  if (options.summarising && events.some((event) => event.type === "history_summarised")) throw new Error("the session already summarised its history, so a replayed summary cannot be measured against it");
  const cap = typeof start.toolOutputCap === "number" ? start.toolOutputCap : DEFAULT_TOOL_OUTPUT_CAP;
  const recordedRules = Array.isArray(start.previewRules) ? start.previewRules.filter((name): name is string => typeof name === "string") : ["cap"];
  const rules = [...(options.preview ?? recordedRules)];

  const argsOf = new Map<string, unknown>();
  for (const event of events) if (event.type === "tool_call") argsOf.set(String(event.toolCallId), event.arguments);

  // Each result's change in characters under `rules`, at the point it entered the record.
  const changes: { seq: number; chars: number }[] = [];
  // Each result as masking would see it under `rules`: the characters it is sent with, in record order.
  const sentChars = new Map<string, number>();
  const notReproduced: string[] = [];
  let replayed = 0;
  let missing = 0;
  for (const event of events) {
    if (event.type !== "tool_result") continue;
    const message = event.message as { toolCallId?: string; content: Content };
    const args = argsOf.get(String(message.toolCallId));
    const again = shownWith(event, args, cap, store, recordedRules);
    sentChars.set(String(message.toolCallId), textOf(message.content).length);
    if (!again) {
      missing++;
      continue;
    }
    replayed++;
    const recordedText = textOf(message.content);
    if (textOf(again) !== recordedText) notReproduced.push(String(message.toolCallId));
    const replayedText = textOf(shownWith(event, args, cap, store, rules)!);
    if (replayedText.length !== recordedText.length) changes.push({ seq: event.seq, chars: replayedText.length - recordedText.length });
    sentChars.set(String(message.toolCallId), replayedText.length);
  }

  // Masking, replayed request by request with the decision a live session makes (`chooseBatch`).
  // The limit the session started with, or (a limit from the price table is not on `session_start`) the one its first turn was measured against.
  const measured = (events.find((event) => event.type === "turn_usage")?.context as { limit?: unknown } | undefined)?.limit;
  const startLimit = (start.contextLimit as { tokens?: unknown } | undefined)?.tokens;
  const limit = typeof startLimit === "number" ? startLimit : typeof measured === "number" ? measured : null;
  const masking: ReplayedMasking | undefined = options.masking ? { ...options.masking, limit, batches: [] } : undefined;
  const results = events.filter((event) => event.type === "tool_result");
  const messageEvents = events.filter((event) => event.type === "assistant_message" || event.type === "tool_result");
  const maskOf = new Map(maskItems(messageEvents.map((event) => event.message)).map((item) => [item.id, item.mask]));
  /** Masked by the replay: tool call id to the characters taken off every later request. */
  const replayMasked = new Map<string, number>();
  // History summaries, replayed request by request with the decision a live session makes (`chooseSummary`).
  const summaries: ReplayedSummaries | undefined = options.summarising ? { ...options.summarising, limit, batches: [] } : undefined;
  let summary: Summary | null = null;
  /** The characters the summary in force takes off a request whose messages (as sent, masks applied) are `sent`. */
  const summarySaving = (sent: readonly unknown[]) => (summary ? JSON.stringify(sent.slice(0, summary.messages)).length - JSON.stringify([summaryMessage(summary.text)]).length : 0);

  const requests: ReplayedRequest[] = [];
  const requestFailures: { index: number; reason: string }[] = [];
  const all = events as SessionEvent[];
  for (const request of requestEvents(all)) {
    if (request.encoding === "none") continue;
    const index = Number(request.index);
    const rebuilt = rebuildRequest(all, index);
    if (!rebuilt.ok) requestFailures.push({ index, reason: rebuilt.reason });
    const bytes = typeof request.byteLength === "number" ? request.byteLength : 0;
    const change = changes.filter((c) => c.seq < request.seq).reduce((sum, c) => sum + c.chars, 0);
    const saved = () => [...replayMasked.values()].reduce((sum, chars) => sum + chars, 0);
    if (masking && limit) {
      // What the session itself masked before this request is already out of its bytes.
      const already = new Set([...masksInForce(events, request.seq).keys(), ...replayMasked.keys()]);
      const items = results
        .filter((event) => event.seq < request.seq)
        .map((event) => {
          const id = String((event.message as { toolCallId?: unknown }).toolCallId);
          return { id, chars: sentChars.get(id) ?? 0, mask: maskOf.get(id) ?? null };
        });
      const batch = chooseBatch(items, already, { tokens: estimate(Math.max(0, bytes + change - saved())), limit, masking: options.masking! });
      if (batch) {
        for (const item of items) if (batch.toolCallIds.includes(item.id)) replayMasked.set(item.id, item.chars - item.mask!.length);
        masking.batches.push({ beforeRequest: index, masked: batch.toolCallIds.length, savedTokens: batch.savedTokens });
      }
    }
    if (summaries && limit) {
      const masks = masksInForce(events, request.seq);
      const sent = applyMasks(events.filter((event) => isMessageEvent(event) && event.seq < request.seq).map((event) => event.message), masks);
      const tokens = estimate(Math.max(0, bytes + change - summarySaving(sent)));
      const batch = chooseSummary(sent, summary, { tokens, limit, summarising: options.summarising! });
      if (batch) {
        summary = { messages: batch.messages, text: batch.text };
        summaries.batches.push({ beforeRequest: index, messages: batch.messages, savedTokens: batch.savedTokens });
      }
      requests.push({ index, recordedTokens: estimate(bytes), tokens: estimate(Math.max(0, bytes + change - summarySaving(sent))) });
      continue;
    }
    requests.push({ index, recordedTokens: estimate(bytes), tokens: estimate(Math.max(0, bytes + change - saved())) });
  }
  for (const failure of checkRecord(events)) {
    if (!requestFailures.some((known) => known.index === failure.index)) requestFailures.push(failure);
  }

  return {
    sessionId: String(start.sessionId),
    recordedRules,
    rules,
    requests,
    total: {
      recordedTokens: requests.reduce((sum, r) => sum + r.recordedTokens, 0),
      tokens: requests.reduce((sum, r) => sum + r.tokens, 0),
    },
    results: { replayed, missing },
    verification: { requestFailures, notReproduced },
    ...(masking ? { masking } : {}),
    ...(summaries ? { summaries } : {}),
  };
}
