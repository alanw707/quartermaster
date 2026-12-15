import { createHash } from "node:crypto";
import type { SessionEvent, SessionRecord } from "./record.ts";
import { BudgetRefused, type Fetch } from "./request-routing.ts";

/**
 * Requests in the session record (ADR-0003): capturing the bytes sent to the
 * provider, storing them without repeating earlier messages, and rebuilding
 * and verifying any request from the record alone.
 *
 * Two event types are written here:
 *
 *   block    { id, value }  A piece of a request body (one message, the system
 *                           prompt, or the tool definitions), stored once.
 *                           `id` is a prefix of the SHA-256 of the value's JSON.
 *   request  { index, method, url, headers, hash, byteLength, encoding, body }
 *                           One request, written before it is sent. `hash` is
 *                           the SHA-256 of the body bytes actually sent.
 *                           With encoding "refs", `body` is the JSON body with
 *                           `system`, `tools` and each of `messages` replaced
 *                           by `{ "$block": id }`. A message reference may also
 *                           carry `cache_control` (the provider's cache marker
 *                           for that request, keyed by content part) and
 *                           `textAsPart` (the message's text was sent as one
 *                           text part, not a bare string), since both move
 *                           from message to message. With encoding "raw", `body`
 *                           is the body text itself (used when the refs form
 *                           would not reproduce the bytes exactly).
 */

/** One HTTP request to the provider, as it was handed to `fetch`. */
export type SentRequest = {
  method: string;
  url: string;
  headers: Record<string, string>;
  /** The body bytes, or undefined when the body could not be read without consuming it. */
  bytes: Uint8Array | undefined;
};

export function sha256(bytes: Uint8Array | string): string {
  return "sha256:" + createHash("sha256").update(bytes).digest("hex");
}

// ---------------------------------------------------------------- capture

/** Header names never recorded. `account` covers Codex's `chatgpt-account-id`. */
const SECRET_HEADER = /auth|key|token|secret|cookie|session|credential|signature|account/i;

/** Headers safe to write to the record: credentials never get this far. */
function safeHeaders(headers: Headers, secrets: string[]): Record<string, string> {
  const safe: Record<string, string> = {};
  headers.forEach((value, name) => {
    if (SECRET_HEADER.test(name)) return;
    if (secrets.some((secret) => secret && value.includes(secret))) return;
    safe[name] = value;
  });
  return safe;
}

function bodyBytes(body: unknown): Uint8Array | undefined {
  if (typeof body === "string") return new TextEncoder().encode(body);
  if (body instanceof Uint8Array) return body;
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  return undefined;
}

/**
 * Wrap `real` so that every request whose URL starts with `baseUrl` is
 * reported to `listener` before it is sent. Pi's providers build their SDK
 * clients on the global `fetch`, which hands a session's requests to this
 * (see request-routing.ts), so this sees the bytes that go on the wire.
 * `secrets` returns values that must never be reported.
 */
export function captureRequests(real: Fetch, baseUrl: string, secrets: () => string[], listener: (request: SentRequest) => void, beforeAttempt?: () => Promise<boolean>): Fetch {
  return async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(baseUrl)) {
      if (beforeAttempt && !(await beforeAttempt())) throw new BudgetRefused("Request stopped at the budget");
      const request = typeof input === "object" && !(input instanceof URL) ? input : undefined;
      const headers = new Headers(init?.headers ?? request?.headers);
      listener({
        method: (init?.method ?? request?.method ?? "GET").toUpperCase(),
        url,
        headers: safeHeaders(headers, secrets()),
        bytes: bodyBytes(init?.body),
      });
    }
    return real(input, init);
  };
}

// ----------------------------------------------------------------- encode

type Json = unknown;
type Ref = { $block: string };

const blockId = (json: string) => createHash("sha256").update(json).digest("hex").slice(0, 16);
const isObject = (value: Json): value is Record<string, Json> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The provider's cache marker moves to the newest message with every request.
 * Lift it out of a message so the message itself is the same block each time.
 * Only a marker that is the last key of a content block is lifted, since that
 * is the only position `restoreCacheMarks` puts it back in.
 */
function liftCacheMarks(message: Json): { message: Json; marks?: Record<string, Json>; textAsPart?: true } {
  if (!isObject(message) || !Array.isArray(message.content)) return { message };
  const marks: Record<string, Json> = {};
  const content = message.content.map((part: Json, i: number) => {
    if (!isObject(part) || Object.keys(part).at(-1) !== "cache_control") return part;
    const { cache_control, ...rest } = part;
    marks[i] = cache_control;
    return rest;
  });
  if (Object.keys(marks).length === 0) return { message };
  // The runner sends user text as text parts (ticket 08), so a message keeps
  // one form with and without the marker and is stored once. Records written
  // before that may hold `textAsPart`, which `restoreCacheMarks` still reads.
  return { message: { ...message, content }, marks };
}

function restoreCacheMarks(message: Json, ref: Record<string, Json>): Json {
  const marks = ref.cache_control;
  if (!isObject(marks) || !isObject(message)) return message;
  const parts =
    ref.textAsPart === true && typeof message.content === "string"
      ? [{ type: "text", text: message.content }]
      : message.content;
  if (!Array.isArray(parts)) return message;
  const content = parts.map((part: Json, i: number) =>
    String(i) in marks && isObject(part) ? { ...part, cache_control: marks[i] } : part,
  );
  return { ...message, content };
}

function expand(body: Json, lookup: (id: string) => Json): Json {
  if (!isObject(body)) return body;
  const resolve = (ref: Json): Json => {
    if (!isObject(ref) || typeof ref.$block !== "string") throw new Error("the request holds something that is not a block reference");
    return restoreCacheMarks(lookup(ref.$block), ref);
  };
  const out: Record<string, Json> = {};
  for (const [key, value] of Object.entries(body)) {
    // Older Responses captures stored input and instructions inline, with only
    // tools referenced. The recorded SHA-256 must still match the exact expansion.
    if (key === "input" && Array.isArray(value) && value.every(item => !isObject(item) || !("$block" in item))) out[key] = value;
    else if (key === "instructions" && (!isObject(value) || !("$block" in value))) out[key] = value;
    else if ((key === "messages" || key === "input") && Array.isArray(value)) out[key] = value.map(resolve);
    else if (key === "system" || key === "instructions" || key === "tools") out[key] = resolve(value);
    else out[key] = value;
  }
  return out;
}

/** Writes request events, and the blocks they refer to, to one session record. */
export class RequestLog {
  /** Block id to the digest of its JSON value. Full historical values stay on disk. */
  private readonly blocks = new Map<string, string>();
  private count = 0;

  /**
   * `earlier`: the events already in a reopened record (a continued session).
   * Its blocks are known, so they are not written again, and its requests are
   * counted, so the next request's number follows on from them.
   */
  constructor(private readonly record: SessionRecord, earlier: readonly SessionEvent[] = []) {
    for (const event of earlier) {
      if (event.type === "block" && typeof event.id === "string") this.blocks.set(event.id, sha256(JSON.stringify(event.value)));
      if (event.type === "request" && typeof event.index === "number") this.count = Math.max(this.count, event.index);
    }
  }

  /** The number of the request written most recently; 0 before the first. */
  get lastIndex(): number {
    return this.count;
  }

  /**
   * Record one request before it is sent. `acceptsImages` is the connected
   * Copilot model's effective modality, not a claim from the request body.
   */
  write(request: SentRequest, acceptsImages?: boolean): void {
    const { bytes, ...rest } = request;
    const base = { index: ++this.count, ...rest, ...(acceptsImages === undefined ? {} : { acceptsImages }) };
    if (!bytes) {
      this.record.append("request", { ...base, hash: null, byteLength: null, encoding: "none", body: null });
      return;
    }
    const text = new TextDecoder().decode(bytes);
    const sent = { hash: sha256(bytes), byteLength: bytes.length };
    const encoded = this.encode(text);
    if (!encoded) {
      this.record.append("request", { ...base, ...sent, encoding: "raw", body: text });
      return;
    }
    for (const [id, json] of encoded.fresh) {
      this.blocks.set(id, sha256(json));
      this.record.append("block", { id, value: JSON.parse(json) });
    }
    this.record.append("request", { ...base, ...sent, encoding: "refs", body: encoded.body });
  }

  /** The refs form of a body, or undefined when it would not rebuild to exactly `text`. */
  private encode(text: string): { body: Json; fresh: Map<string, string> } | undefined {
    let parsed: Json;
    try {
      parsed = JSON.parse(text);
    } catch {
      return undefined;
    }
    if (!isObject(parsed)) return undefined;

    const fresh = new Map<string, string>();
    const values = new Map<string, string>();
    let clash = false;
    const ref = (value: Json): Ref => {
      const json = JSON.stringify(value);
      const id = blockId(json);
      const digest = sha256(json);
      const known = this.blocks.get(id);
      if (known !== undefined && known !== digest) clash = true;
      if (known === undefined && !fresh.has(id)) fresh.set(id, json);
      values.set(id, json);
      return { $block: id };
    };
    const body: Record<string, Json> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if ((key === "messages" || key === "input") && Array.isArray(value)) {
        body[key] = value.map((item: Json) => {
          const { message, marks, textAsPart } = liftCacheMarks(item);
          if (!marks) return ref(message);
          return { ...ref(message), cache_control: marks, ...(textAsPart ? { textAsPart } : {}) };
        });
      } else if (key === "system" || key === "instructions" || key === "tools") body[key] = ref(value);
      else body[key] = value;
    }
    if (clash) return undefined;

    // Check now, while the bytes are at hand, that the record rebuilds them.
    const lookup = (id: string) => JSON.parse(values.get(id)!);
    // The body goes through JSON once more on its way into and out of the file.
    const stored = JSON.parse(JSON.stringify(body));
    if (JSON.stringify(expand(stored, lookup)) !== text) return undefined;
    return { body, fresh };
  }
}

// ---------------------------------------------------------------- rebuild

export type Rebuilt =
  | { ok: true; bytes: Uint8Array; hash: string }
  | { ok: false; reason: string; expected?: string; actual?: string };

/** The statement `qm request` prints when a rebuilt request matches the hash of the bytes sent. */
export function verifiedStatement(index: number, count: number, sessionId: string, hash: string, byteLength: number): string {
  return (
    `Verified: request ${index} of ${count} of session ${sessionId}, rebuilt from the record, ` +
    `matches the hash of the bytes sent (${hash}, ${byteLength} bytes).`
  );
}

/** The first line `qm request` prints when verification fails, without its `qm: ` prefix. */
export function failedStatement(index: number, sessionId: string, reason: string): string {
  return `VERIFICATION FAILED for request ${index} of session ${sessionId}: ${reason}.`;
}

export function requestEvents(events: SessionEvent[]): SessionEvent[] {
  return events.filter((event) => event.type === "request");
}

/** Rebuild request `index` (from 1) from a session's events alone, and check it against the recorded hash. */
export function rebuildRequest(events: SessionEvent[], index: number): Rebuilt {
  const request = requestEvents(events).find((event) => event.index === index);
  if (!request) return { ok: false, reason: `the record has no request ${index}` };
  const expected = request.hash;
  if (typeof expected !== "string") {
    return { ok: false, reason: "the record holds no hash for this request, so it cannot be verified" };
  }

  let text: string;
  if (request.encoding === "raw" && typeof request.body === "string") {
    text = request.body;
  } else if (request.encoding === "refs") {
    const blocks = new Map<string, Json>();
    for (const event of events) {
      // A request is built only from blocks written before it.
      if (event.seq >= request.seq) break;
      if (event.type === "block" && typeof event.id === "string") blocks.set(event.id, event.value);
    }
    try {
      text = JSON.stringify(
        expand(request.body, (id) => {
          if (!blocks.has(id)) throw new Error(`block ${id} is missing from the record`);
          return blocks.get(id);
        }),
      );
    } catch (error) {
      return { ok: false, reason: (error as Error).message, expected };
    }
  } else {
    return { ok: false, reason: `the request is stored in a form this version cannot read (${String(request.encoding)})`, expected };
  }

  const bytes = new TextEncoder().encode(text);
  const actual = sha256(bytes);
  if (actual !== expected) {
    return { ok: false, reason: "the rebuilt request does not match the hash of the bytes that were sent", expected, actual };
  }
  return { ok: true, bytes, hash: actual };
}
