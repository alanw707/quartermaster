import { isDeepStrictEqual } from "node:util";
import type { SessionEvent } from "./record.ts";
import { rebuildRequest, requestEvents } from "./requests.ts";
import { modelInEffect } from "./model-switch.ts";
import { downgradeImages } from "./image-downgrade.ts";
import { masksInForce } from "./context/masking.ts";
import { isMessageEvent, summaryInForce } from "./context/summary.ts";

/**
 * The per-message rebuild check (milestone five, ticket 03; ADR-0013).
 *
 * The hash check (requests.ts) proves a request's bytes are in the record.
 * This proves the record *explains* them: the request's messages, rebuilt
 * from the record's message events alone (`user_message`, `assistant_message`
 * and `tool_result`, in order, before the request), equal the messages sent,
 * one by one. A hook that rewrote the conversation before a request would
 * pass the first and fail this.
 *
 * Each side is read as a sequence of pieces: user text, reply text, a tool
 * call (name and arguments), a tool result (its text). That makes one
 * comparison serve every wire format, which group the same pieces in
 * different messages (Anthropic sends a turn's tool results in one user
 * message, chat completions one `tool` message each, responses one item
 * each). The record side follows the two rules Pi applies to every wire
 * before sending (its `transformMessages`): a reply that ended in an error or
 * was aborted is never sent again, and a tool call left without a result is
 * answered "No result provided".
 *
 * A session may switch model (ADR-0018), so each request is read with the
 * model and wire in effect when it was sent (`modelInEffect`), as Pi reads it:
 * a reply's thinking from another model goes as plain text, and chat
 * completions sends a reply's text parts joined into one string.
 *
 * Left out of the comparison: the system prompt and tool definitions (fixed
 * at `session_start` and checked by the hash), ordinary image parts, and the
 * model's reasoning, which a wire may carry encrypted or not at all. For
 * text-only Copilot requests, a recorded image explains the text notice sent
 * instead. Vision-enabled Copilot Chat Completions sends a separate user
 * message for each run of tool results with images; match that whole message.
 * Reasoning sent back as plain text is matched to the recorded thinking.
 */

type Json = any;

type Piece =
  | { kind: "user"; text: string }
  | { kind: "reply"; text: string }
  | { kind: "thinking"; text: string }
  | { kind: "call"; name: string; arguments: string }
  | { kind: "result"; text: string };

/** A piece of the record, with the event it came from. */
type ToolImage = { seq: number; url: string };
type RecordPiece = (Piece | { kind: "toolImages"; images: ToolImage[]; resultCount: number }) & { seq: number; type: string; toolCallId?: string; masked?: true };
const TOOL_IMAGE_NOTICE = "Attached image(s) from tool result:";
/** A piece of the request, with the position of its message among the request's messages (from 0, system messages not counted). */
type SentPiece = Piece & { message: number; toolSlot?: number };

/** One of the request's messages, with the record events it was rebuilt from (their `seq`), in order. */
export type ExplainedMessage = {
  /** Position in the body's `messages` (or `input`) array, from 0, system messages included. */
  position: number;
  events: number[];
  /** When requested, the matched record identity at each tool block/item, in wire order. `masked` means it sent a recorded reference instead. */
  tools?: ({ seq: number; toolCallId: string; masked?: true } | undefined)[];
};

export type MessageCheck = { ok: true; messages: ExplainedMessage[] } | { ok: false; reason: string };

/** A request of a record that does not pass: its number and why. */
export type CheckFailure = { index: number; reason: string };

const isObject = (value: Json): value is Record<string, Json> => typeof value === "object" && value !== null && !Array.isArray(value);
const blank = (text: string) => text.trim().length === 0;

/** JSON with object keys sorted, so arguments sent as a string and as an object compare equal. */
function canonical(value: Json): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (isObject(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? {});
}

/** Arguments as the wire carries them: an object, or (chat completions, responses) its JSON text. */
function argumentsOf(value: Json): string {
  if (typeof value !== "string") return canonical(value);
  try {
    return canonical(JSON.parse(value));
  } catch {
    return JSON.stringify(value);
  }
}

/** The text of content that is a string or a list of parts; parts that are not text (images) are left out. */
function textOf(content: Json): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((part) => isObject(part) && typeof part.text === "string" && ["text", "input_text", "output_text"].includes(part.type))
    .map((part) => part.text)
    .join("\n");
}

/** Pi's provider name for each of Quartermaster's, as an assistant message records it. */
const PI_PROVIDER: Record<string, string> = { openrouter: "openrouter", opencode: "opencode", "opencode-go": "opencode-go", anthropic: "anthropic", copilot: "github-copilot", codex: "openai-codex" };

/** The model a request was sent to, as Pi compares it with a reply's own (its transform-messages). */
type Target = { provider: string; api: string; model: string } | undefined;

/** The record's message events before `seq`, as the pieces Pi sends for them to `target`. */
function recordPieces(events: readonly SessionEvent[], before: number, target: Target, alignTools: boolean, copilotImages: boolean | undefined): RecordPiece[] {
  const textOnlyCopilot = copilotImages === false;
  const groupToolImages = target?.api === "openai-completions" && copilotImages === true;
  const pieces: RecordPiece[] = [];
  // A masked result was sent as its one-line reference (ADR-0020): the masks recorded before this request.
  const masks = masksInForce(events, before);
  // A summarised range was sent as one user message carrying its recorded summary (ADR-0028), in place of its messages.
  const summary = summaryInForce(events, before);
  let messageCount = 0;
  // Pi's second pass: a tool call with no result by the next reply or user message is answered for it.
  let pending: { id: string; seq: number }[] = [];
  const answered = new Set<string>();
  // Pi emits the image message *after* all consecutive transformed tool
  // results, including any synthetic results inserted by settle().
  let images: ToolImage[] = [];
  let resultCount = 0;
  const addResult = (piece: Extract<RecordPiece, { kind: "result" }>) => {
    pieces.push(piece);
    resultCount++;
  };
  const flushToolImages = () => {
    if (images.length > 0) pieces.push({ kind: "toolImages", images, resultCount, seq: images[0]!.seq, type: "tool_result" });
    images = [];
    resultCount = 0;
  };
  const settle = () => {
    for (const call of pending) {
      if (!answered.has(call.id)) addResult({ kind: "result", text: "No result provided", seq: call.seq, type: "assistant_message" });
    }
    pending = [];
    answered.clear();
  };
  for (const event of events) {
    if (event.seq >= before) break;
    const message = event.message as Json;
    if (!isObject(message)) continue;
    const at = { seq: event.seq, type: event.type };
    if (summary && isMessageEvent(event)) {
      const n = messageCount++;
      if (n < summary.messages) {
        // The first message of the range stands for the summary; the rest are covered by it, calls with their results.
        if (n === 0) pieces.push({ kind: "user", text: summary.text, seq: summarySeq(events, before), type: "history_summarised" });
        continue;
      }
    }
    if (event.type === "user_message") {
      settle();
      flushToolImages();
      const parts = typeof message.content === "string" ? [{ type: "text", text: message.content }] : message.content;
      for (const part of Array.isArray(parts) ? (textOnlyCopilot ? downgradeImages(parts, "user") : parts) : []) {
        if (part?.type === "text" && !blank(part.text)) pieces.push({ kind: "user", text: part.text, ...at });
      }
    } else if (event.type === "assistant_message") {
      settle();
      // A reply that failed or was cut off is never sent again.
      if (message.stopReason === "error" || message.stopReason === "aborted") continue;
      flushToolImages();
      // Sent to the model that wrote it, its thinking goes as thinking; to another, as plain text.
      const sameModel = !target || (message.provider === target.provider && message.api === target.api && message.model === target.model);
      const own: RecordPiece[] = [];
      for (const part of Array.isArray(message.content) ? message.content : []) {
        if (part?.type === "text" && !blank(part.text)) own.push({ kind: "reply", text: part.text, ...at });
        else if (part?.type === "thinking" && typeof part.thinking === "string" && !blank(part.thinking)) {
          own.push({ kind: sameModel ? "thinking" : "reply", text: part.thinking, ...at });
        } else if (part?.type === "toolCall") {
          own.push({ kind: "call", name: String(part.name), arguments: argumentsOf(part.arguments ?? {}), ...at,
            ...(alignTools && typeof part.id === "string" ? { toolCallId: part.id } : {}) });
          pending.push({ id: String(part.id), seq: event.seq });
        }
      }
      if (target?.api === "openai-completions") {
        // Chat completions sends the text parts as one string, joined with nothing between, before the calls.
        const replies = own.filter((piece) => piece.kind === "reply");
        const joined: RecordPiece[] = replies.length > 0 ? [{ kind: "reply", text: replies.map((piece) => (piece as { text: string }).text).join(""), ...at }] : [];
        pieces.push(...own.filter((piece) => piece.kind === "thinking"), ...joined, ...own.filter((piece) => piece.kind === "call"));
      } else {
        pieces.push(...own);
      }
    } else if (event.type === "tool_result") {
      answered.add(String(message.toolCallId));
      const mask = masks.get(String(message.toolCallId));
      const content = textOnlyCopilot && mask === undefined && Array.isArray(message.content)
        ? downgradeImages(message.content, "toolResult") : message.content;
      addResult({ kind: "result", text: mask ?? textOf(content), ...at,
        ...(alignTools && typeof message.toolCallId === "string"
          ? { toolCallId: message.toolCallId, ...(mask !== undefined ? { masked: true } : {}) } : {}) });
      if (groupToolImages && mask === undefined && Array.isArray(content)) {
        for (const part of content) {
          if (part?.type === "image" && typeof part.mimeType === "string" && typeof part.data === "string") {
            images.push({ seq: event.seq, url: `data:${part.mimeType};base64,${part.data}` });
          }
        }
      }
    }
  }
  settle();
  flushToolImages();
  return pieces;
}

/** The seq of the `history_summarised` in force before `before`: the event a summary message is explained by. */
function summarySeq(events: readonly SessionEvent[], before: number): number {
  return events.findLast((event) => event.type === "history_summarised" && event.seq < before)!.seq;
}

/** A request body's messages (`messages`, or responses' `input`), each with its position. */
function sentMessages(body: Json): { item: Json; position: number }[] {
  const items: Json[] = Array.isArray(body?.input) ? body.input : Array.isArray(body?.messages) ? body.messages : [];
  return items.map((item, position) => ({ item, position })).filter(({ item }) => !(isObject(item) && (item.role === "system" || item.role === "developer")));
}

/** The pieces of one message as sent, in any of the wire formats. */
function piecesOfItem(item: Json): Piece[] {
  if (!isObject(item)) return [];
  const pieces: Piece[] = [];
  const text = (kind: "user" | "reply", value: string) => {
    if (!blank(value)) pieces.push({ kind, text: value });
  };
  // Responses items.
  if (item.type === "function_call") return [{ kind: "call", name: String(item.name), arguments: argumentsOf(item.arguments) }];
  if (item.type === "function_call_output") return [{ kind: "result", text: textOf(item.output) }];
  if (item.type === "reasoning") return [];
  // Chat completions' tool result.
  if (item.role === "tool") return [{ kind: "result", text: textOf(item.content) }];
  const kind = item.role === "assistant" ? "reply" : "user";
  if (typeof item.content === "string") text(kind, item.content);
  for (const part of Array.isArray(item.content) ? item.content : []) {
    if (!isObject(part)) continue;
    if (["text", "input_text", "output_text"].includes(part.type) && typeof part.text === "string") text(kind, part.text);
    else if (part.type === "tool_use") pieces.push({ kind: "call", name: String(part.name), arguments: argumentsOf(part.input ?? {}) });
    else if (part.type === "tool_result") pieces.push({ kind: "result", text: textOf(part.content) });
    else if (part.type === "thinking" && typeof part.thinking === "string" && !blank(part.thinking)) pieces.push({ kind: "thinking", text: part.thinking });
  }
  // Chat completions' tool calls.
  for (const call of Array.isArray(item.tool_calls) ? item.tool_calls : []) {
    pieces.push({ kind: "call", name: String(call?.function?.name), arguments: argumentsOf(call?.function?.arguments) });
  }
  return pieces;
}

/** Compare the whole Pi-generated item, with image order significant but object key order irrelevant. */
function matchesToolImages(item: Json, images: readonly ToolImage[]): boolean {
  return isDeepStrictEqual(item, {
    role: "user",
    content: [
      { type: "text", text: TOOL_IMAGE_NOTICE },
      ...images.map(({ url }) => ({ type: "image_url", image_url: { url } })),
    ],
  });
}

const DESCRIBE: Record<RecordPiece["kind"], string> = {
  user: "user text",
  reply: "reply text",
  thinking: "reasoning",
  call: "a tool call",
  result: "a tool result",
  toolImages: "a grouped tool image message",
};

/** Placeholders a wire sends for a tool result with no text. */
const EMPTY_RESULT = new Set(["", "(see attached image)", "(no output)"]);

function same(a: Piece, b: Piece): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "call" && b.kind === "call") return a.name === b.name && a.arguments === b.arguments;
  if (a.kind === "result" && b.kind === "result") return a.text === b.text || (a.text === "" && EMPTY_RESULT.has(b.text));
  return (a as { text: string }).text === (b as { text: string }).text;
}

/**
 * Check request `index` (from 1): its messages, rebuilt from the record's
 * message events alone, equal the messages it sent, one by one. The request
 * must first rebuild to its hash; one that does not fails here too.
 */
export function checkMessages(events: readonly SessionEvent[], index: number): MessageCheck {
  const request = requestEvents(events as SessionEvent[]).find((event) => event.index === index);
  if (!request) return { ok: false, reason: `the record has no request ${index}` };
  const rebuilt = rebuildRequest(events as SessionEvent[], index);
  if (!rebuilt.ok) return { ok: false, reason: `the request does not rebuild to its hash, so its messages cannot be checked (${rebuilt.reason})` };
  let body: Json;
  try {
    body = JSON.parse(new TextDecoder().decode(rebuilt.bytes));
  } catch {
    return { ok: false, reason: "the request body is not JSON, so its messages cannot be checked" };
  }

  return checkMessagesInBody(events, request.seq, body);
}

/** Compare the messages of an already hash-verified body. */
export function checkMessagesInBody(events: readonly SessionEvent[], before: number, body: unknown, alignTools = false): MessageCheck {
  // The model in effect when the request was sent (ADR-0018).
  const inEffect = modelInEffect(events, before);
  const target = inEffect.provider && inEffect.wire && inEffect.model ? { provider: PI_PROVIDER[inEffect.provider] ?? inEffect.provider, api: inEffect.wire, model: inEffect.model } : undefined;
  // The same model may advertise different modalities on continuation. Use
  // the capability recorded for this request, never the placeholder on the wire.
  const request = events.find(event => event.seq === before && event.type === "request");
  // A tool's own request (a web search) carries none of the conversation's messages.
  if (request?.purpose !== undefined) return { ok: true, messages: [] };
  const copilotImages = inEffect.provider === "copilot" && typeof request?.acceptsImages === "boolean" ? request.acceptsImages : undefined;
  const recorded = recordPieces(events, before, target, alignTools, copilotImages);
  const messages = sentMessages(body);
  const sent: SentPiece[] = messages.flatMap(({ item }, message) => {
    let slot = 0;
    return piecesOfItem(item).map(piece => ({ ...piece, message,
      ...(alignTools && (piece.kind === "call" || piece.kind === "result") ? { toolSlot: slot++ } : {}),
    }));
  });
  const explained: ExplainedMessage[] = messages.map(({ position }) => ({ position, events: [] }));
  const explain = (piece: SentPiece, by: RecordPiece) => {
    const item = explained[piece.message]!;
    for (const seq of by.kind === "toolImages" ? by.images.map(image => image.seq) : [by.seq]) {
      if (!item.events.includes(seq)) item.events.push(seq);
    }
    if (piece.toolSlot !== undefined && by.toolCallId !== undefined) {
      (item.tools ??= [])[piece.toolSlot] = { seq: by.seq, toolCallId: by.toolCallId, ...(by.masked ? { masked: true } : {}) };
    }
  };
  const name = (piece: RecordPiece) => `the record's ${piece.type} (seq ${piece.seq})`;
  const where = (piece: SentPiece) => `request message ${piece.message + 1}`;
  const matches = (want: RecordPiece, got: SentPiece, sentIndex: number) => {
    if (want.kind !== "toolImages") return same(want, got);
    const current = messages[got.message]!;
    if (got.kind !== "user" || !matchesToolImages(current.item, want.images)) return false;
    // Check the already-matched results against raw wire positions: even a
    // message that contributes no pieces must not interrupt this run.
    for (let offset = 1; offset <= want.resultCount; offset++) {
      const result = sent[sentIndex - offset];
      if (result?.kind !== "result") return false;
      const wire = messages[result.message]!;
      if (wire.item?.role !== "tool" || wire.position !== current.position - offset) return false;
    }
    return true;
  };

  let r = 0;
  let s = 0;
  while (r < recorded.length || s < sent.length) {
    const want = recorded[r];
    const got = sent[s];
    // Reasoning is the model's own: sent as recorded, as plain text, or not at all.
    if (want?.kind === "thinking") {
      if (got && (got.kind === "thinking" || got.kind === "reply") && got.text === want.text) {
        explain(got, want);
        s++;
      }
      r++;
      continue;
    }
    if (got?.kind === "thinking") {
      s++;
      continue;
    }
    if (want && got && matches(want, got, s)) {
      explain(got, want);
      r++;
      s++;
      continue;
    }
    if (!got) return { ok: false, reason: `${name(want!)} holds ${DESCRIBE[want!.kind]} that the request does not send` };
    if (!want) return { ok: false, reason: `${where(got)} holds ${DESCRIBE[got.kind]} the record does not have` };
    return {
      ok: false,
      reason: `${where(got)} does not follow from the record: it holds ${DESCRIBE[got.kind]} where ${name(want)} holds ${DESCRIBE[want.kind]}${
        want.kind === got.kind ? " that differs" : ""
      }`,
    };
  }
  // A message with nothing left after reasoning is set aside (a responses `reasoning` item) needs no event.
  return { ok: true, messages: explained };
}

/** Every request of a record that fails the hash check or the rebuild check, in order; empty when all pass. */
export function checkRecord(events: readonly SessionEvent[]): CheckFailure[] {
  const failures: CheckFailure[] = [];
  for (const request of requestEvents(events as SessionEvent[])) {
    const index = Number(request.index);
    // Requests the provider never got a body for (`encoding: "none"`) have nothing to check.
    if (request.encoding === "none") continue;
    const checked = checkMessages(events, index);
    if (!checked.ok) failures.push({ index, reason: checked.reason });
  }
  return failures;
}

/** The statement `qm request` prints when a request passes the rebuild check. */
export function rebuiltStatement(index: number, count: number): string {
  if (count === 0) return `Rebuilt: request ${index} is a tool's own and carries none of the conversation's messages.`;
  return `Rebuilt: each of request ${index}'s ${count} message${count === 1 ? "" : "s"} follows from the record's message events, one by one.`;
}

/** The line `qm request` prints when a request fails the rebuild check, without its `qm: ` prefix. */
export function rebuildFailedStatement(index: number, sessionId: string, reason: string): string {
  return `REBUILD CHECK FAILED for request ${index} of session ${sessionId}: ${reason}.`;
}
