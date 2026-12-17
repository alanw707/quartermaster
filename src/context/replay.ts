import { planMasks, planSummary, type PlanInput } from "./strategy.ts";
import { modelInEffect } from "../model-switch.ts";
import { cappedLimit } from "../handoff-settings.ts";
import { contextCharacters, historyCharacters, estimate, fixedCharacters } from "./size.ts";
import type { AgentToolResult } from "@mariozechner/pi-agent-core";
import type { SessionEvent } from "../record.ts";
import { checkRecord } from "../rebuild-check.ts";
import { rebuildRequest, requestEvents } from "../requests.ts";
import { DEFAULT_TOOL_OUTPUT_CAP } from "../tools/cap.ts";
import type { OutputStore } from "./output-store.ts";
import { choose, textOf, type PreviewInput } from "./preview.ts";
import { applyMasks, masksInForce, type Masking } from "./masking.ts";
import { summaryInForce, isMessageEvent, summaryMessage, type Summary, type Summarising } from "./summary.ts";

/**
 * Replay (milestone seven): what a recorded session would have sent with other
 * context rules, worked out from the record and the Output Store alone. No
 * tool runs and no provider is asked.
 *
 * Each tool result's stored full text is put through the given rules; the
 * difference from what was recorded is carried into every later request.
 * Sizes are estimates, a quarter of the characters (marked "≈" wherever they
 * are shown), using rebuilt JSON with an allowance for images.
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
  const changes: { seq: number; id: string; chars: number }[] = [];
  const replacements = new Map<SessionEvent, Content>();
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
    const content = shownWith(event, args, cap, store, rules)!;
    const replayedText = textOf(content);
    if ((options.summarising || options.masking) && replayedText !== recordedText) replacements.set(event, content);
    if (replayedText.length !== recordedText.length) changes.push({ seq: event.seq, id: String(message.toolCallId), chars: replayedText.length - recordedText.length });
    sentChars.set(String(message.toolCallId), replayedText.length);
  }

  // Masking, replayed request by request with the decision a live session makes (`chooseBatch`).
  // The limit the session started with, or (a limit from the price table is not on `session_start`) the one its first turn was measured against.
  const measured = (events.find((event) => event.type === "turn_usage" || event.type === "model_changed")?.context as { limit?: unknown } | undefined)?.limit;
  const startLimit = (start.contextLimit as { tokens?: unknown } | undefined)?.tokens;
  const limit = typeof startLimit === "number" ? startLimit : typeof measured === "number" ? measured : null;
  const contextCap = (start.settings as { contextCap?: number } | undefined)?.contextCap ?? 1;
  const initial = limit ? cappedLimit(limit, contextCap) : null;
  const masking: ReplayedMasking | undefined = options.masking ? { ...options.masking, limit: initial, batches: [] } : undefined;
  const results = events.filter((event) => event.type === "tool_result");
  const tools = Array.isArray(start.tools) ? start.tools : [];
  let fixedChars = fixedCharacters(String(start.systemPrompt ?? ""), tools);
  const replayLines = new Map<string, string>();
  /** Masked by the replay: tool call id to the characters taken off every later request. */
  const replayMasked = new Map<string, number>();
  // History summaries, replayed request by request with the decision a live session makes (`chooseSummary`).
  const summaries: ReplayedSummaries | undefined = options.summarising ? { ...options.summarising, limit: initial, batches: [] } : undefined;
  let summary: Summary | null = null;
  /** The characters the summary in force takes off a request whose messages (as sent, masks applied) are `sent`. */
  const summarySaving = (sent: readonly unknown[]) => (summary ? historyCharacters(sent.slice(0, summary.messages)) - historyCharacters([summaryMessage(summary.text)]) : 0);

  const requests: ReplayedRequest[] = [];
  const requestFailures: { index: number; reason: string }[] = [];
  const all = events as SessionEvent[];
  let window = limit;
  let cursor = 0;
  const recordedMasks = new Set<string>();
  const conversation = events.filter(isMessageEvent);
  let covered = -1;
  for (const request of requestEvents(all)) {
    while (cursor < events.length && events[cursor]!.seq < request.seq) {
      const event = events[cursor++]!;
      if (event.type === "skills_refreshed" && typeof event.systemPrompt === "string") fixedChars = fixedCharacters(event.systemPrompt, tools);
      if (event.type === "history_summarised") {
        const n = Number((event.range as { messages?: number })?.messages);
        covered = conversation[n - 1]?.seq ?? covered;
        for (const result of results) {
          if (result.seq > covered) break;
          const id = String((result.message as { toolCallId?: string }).toolCallId);
          replayMasked.delete(id);
          replayLines.delete(id);
        }
      }
      if (event.type === "context_masked" && Array.isArray(event.toolCallIds)) {
        for (const id of event.toolCallIds) {
          recordedMasks.add(String(id));
          replayMasked.delete(String(id));
          replayLines.delete(String(id));
        }
      }
      if (event.type === "model_changed") {
        const stated = (event.contextLimit as { tokens?: number } | undefined)?.tokens;
        const next = events.slice(cursor).find(e => e.type === "turn_usage" || e.type === "model_changed");
        window = stated ?? (next?.context as { limit?: number } | undefined)?.limit ?? null;
      }
    }
    const limit = window ? cappedLimit(window, contextCap) : null;
    if (request.encoding === "none") continue;
    if (masking) masking.limit ??= limit;
    if (summaries) summaries.limit ??= limit;
    const index = Number(request.index);
    const rebuilt = rebuildRequest(all, index);
    if (!rebuilt.ok) requestFailures.push({ index, reason: rebuilt.reason });
    let chars = typeof request.byteLength === "number" ? request.byteLength : 0;
    if (rebuilt.ok) {
      try {
        chars = contextCharacters(JSON.parse(new TextDecoder().decode(rebuilt.bytes)));
      } catch {
        requestFailures.push({ index, reason: "request body is not JSON" });
      }
    }
    const change = changes.filter((c) => c.seq > covered && c.seq < request.seq && !recordedMasks.has(c.id)).reduce((sum, c) => sum + c.chars, 0);
    const saved = () => [...replayMasked.values()].reduce((sum, chars) => sum + chars, 0);
    if ((masking && limit) || (summaries && (limit || summary))) {
      const masks = masksInForce(events, request.seq);
      for (const [id, line] of replayLines) masks.set(id, line);
      const messages = conversation.filter(event => event.seq < request.seq).map(event => {
        const content = replacements.get(event);
        return content ? { ...(event.message as object), content } : event.message;
      });
      const { provider, model } = modelInEffect(events, request.seq);
      const plan: PlanInput = { messages, masks, summary: summaries ? summary : summaryInForce(events, request.seq),
        fixedChars, limit: limit ?? 0, model, provider };
      if (masking && limit) {
        const batch = planMasks(plan, masking);
        if (batch) {
          for (const [id, line] of batch.lines) {
            replayLines.set(id, line);
            replayMasked.set(id, (sentChars.get(id) ?? 0) - line.length);
          }
          masking.batches.push({ beforeRequest: index, masked: batch.toolCallIds.length, savedTokens: batch.savedTokens });
        }
      }
      if (summaries) {
        const batch = limit ? planSummary(plan, summaries) : null;
        if (batch) {
          summary = { messages: batch.messages, text: batch.text };
          summaries.batches.push({ beforeRequest: index, messages: batch.messages, savedTokens: batch.savedTokens });
        }
        const saving = summarySaving(applyMasks(messages, masks));
        requests.push({ index, recordedTokens: estimate(chars), tokens: estimate(Math.max(0, chars + change - saving)) });
        continue;
      }
    }
    requests.push({ index, recordedTokens: estimate(chars), tokens: estimate(Math.max(0, chars + change - saved())) });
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
