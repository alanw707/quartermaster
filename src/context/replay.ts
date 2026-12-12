import type { AgentToolResult } from "@mariozechner/pi-agent-core";
import type { SessionEvent } from "../record.ts";
import { checkRecord } from "../rebuild-check.ts";
import { rebuildRequest, requestEvents } from "../requests.ts";
import { DEFAULT_TOOL_OUTPUT_CAP } from "../tools/cap.ts";
import type { OutputStore } from "./output-store.ts";
import { choose, textOf, type PreviewInput } from "./preview.ts";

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
};

const estimate = (chars: number) => Math.round(chars / 4);

/** What `rules` would show the model of one recorded result, from its stored full text; undefined when it cannot be known. */
function shownWith(event: SessionEvent, args: unknown, cap: number, store: OutputStore, rules: readonly string[]): Content | undefined {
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
  const cap = typeof start.toolOutputCap === "number" ? start.toolOutputCap : DEFAULT_TOOL_OUTPUT_CAP;
  const recordedRules = Array.isArray(start.previewRules) ? start.previewRules.filter((name): name is string => typeof name === "string") : ["cap"];
  const rules = [...(options.preview ?? recordedRules)];

  const argsOf = new Map<string, unknown>();
  for (const event of events) if (event.type === "tool_call") argsOf.set(String(event.toolCallId), event.arguments);

  // Each result's change in characters under `rules`, at the point it entered the record.
  const changes: { seq: number; chars: number }[] = [];
  const notReproduced: string[] = [];
  let replayed = 0;
  let missing = 0;
  for (const event of events) {
    if (event.type !== "tool_result") continue;
    const message = event.message as { toolCallId?: string; content: Content };
    const args = argsOf.get(String(message.toolCallId));
    const again = shownWith(event, args, cap, store, recordedRules);
    if (!again) {
      missing++;
      continue;
    }
    replayed++;
    const recordedText = textOf(message.content);
    if (textOf(again) !== recordedText) notReproduced.push(String(message.toolCallId));
    const replayedText = textOf(shownWith(event, args, cap, store, rules)!);
    if (replayedText.length !== recordedText.length) changes.push({ seq: event.seq, chars: replayedText.length - recordedText.length });
  }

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
    requests.push({ index, recordedTokens: estimate(bytes), tokens: estimate(Math.max(0, bytes + change)) });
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
  };
}
