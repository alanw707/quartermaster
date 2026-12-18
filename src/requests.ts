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

/**
 * A block-backed piece of an encoded request body: a message (an item of
 * `messages` or `input`) or the `system`, `instructions` or `tools` value, with
 * where it is in the body's text, the value parsed from it and the reference
 * stored for it.
 */
type Piece = { key: string; item?: number; start: number; end: number; value: Json; ref: Json };

/** The request encoded most recently, kept so the next one need only work through what changed. */
type Encoded = { text: string; pieces: Piece[] };

type Encoding = { parsed?: Json; body?: Json; fresh: Map<string, Json>; digests: Map<string, string> };

/** The length of the text `a` and `b` both start with, found a slice at a time by native comparison. */
function commonPrefix(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  let at = 0;
  let step = 1 << 16;
  while (at < n) {
    const end = Math.min(n, at + step);
    if (a.slice(at, end) === b.slice(at, end)) at = end;
    else if (step > 64) step >>= 4;
    else {
      while (at < end && a.charCodeAt(at) === b.charCodeAt(at)) at++;
      return at;
    }
  }
  return at;
}

/** The first character of JSON that ends where its own syntax says (an object, array or string), so text that starts with it holds the same value. */
const delimited = (first: string | undefined) => first === "{" || first === "[" || first === '"';

/** Writes request events, and the blocks they refer to, to one session record. */
export class RequestLog {
  /** Block id to the digest of its JSON value. Full historical values stay on disk. */
  private readonly blocks = new Map<string, string>();
  private count = 0;
  /**
   * The last request written in the refs form. A request repeats most of the one
   * before it (the conversation grows at its end), so the pieces of text the two
   * share keep what was worked out for them, already parsed, hashed and checked:
   * only the rest is parsed, hashed and checked again.
   */
  private previous: Encoded | undefined;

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
   * Returns the body parsed when it is a JSON object or array, so the prefix
   * watch (`TurnWarnings.observeBody`) need not parse it again; undefined otherwise.
   */
  write(request: SentRequest, acceptsImages?: boolean): Json | undefined {
    const { bytes, ...rest } = request;
    const base = { index: ++this.count, ...rest, ...(acceptsImages === undefined ? {} : { acceptsImages }) };
    if (!bytes) {
      this.record.append("request", { ...base, hash: null, byteLength: null, encoding: "none", body: null });
      return undefined;
    }
    const text = new TextDecoder().decode(bytes);
    const sent = { hash: sha256(bytes), byteLength: bytes.length };
    const encoded = this.encode(text);
    if (!encoded.body) {
      this.record.append("request", { ...base, ...sent, encoding: "raw", body: text });
      return encoded.parsed;
    }
    for (const [id, value] of encoded.fresh) {
      this.blocks.set(id, encoded.digests.get(id)!);
      this.record.append("block", { id, value });
    }
    this.record.append("request", { ...base, ...sent, encoding: "refs", body: encoded.body });
    return encoded.parsed;
  }

  /** The refs form of a body, with no `body` when it would not rebuild to exactly `text`. */
  private encode(text: string): Encoding {
    const previous = this.previous;
    this.previous = undefined;
    if (previous) {
      // The pieces wholly inside the text both requests start with are the same pieces, in the same places.
      const shared = commonPrefix(previous.text, text);
      const reused: Piece[] = [];
      for (const piece of previous.pieces) {
        if (piece.end > shared) break;
        reused.push(piece);
      }
      const again = this.encodeWith(text, previous, reused);
      if (again?.body) return again;
      // Anything unexpected is worked out again from the text alone.
    }
    return this.encodeWith(text, undefined, []) ?? { fresh: new Map(), digests: new Map() };
  }

  /**
   * Parse `text` and work out its refs form, taking each of `reused` (the earlier
   * request's pieces in the text both start with) as it was. Undefined when the
   * reused pieces do not fit, so the text is worked out again on its own.
   */
  private encodeWith(text: string, previous: Encoded | undefined, reused: readonly Piece[]): Encoding | undefined {
    const fresh = new Map<string, Json>();
    const digests = new Map<string, string>();
    let parsed: Json;
    try {
      // A reused piece is parsed already: it is read as a 0, and its value put back.
      let patched = "";
      let at = 0;
      for (const piece of reused) {
        patched += text.slice(at, piece.start) + "0";
        at = piece.end;
      }
      parsed = JSON.parse(reused.length ? patched + text.slice(at) : text);
    } catch {
      return previous ? undefined : { fresh, digests };
    }
    if (!parsed || typeof parsed !== "object") return previous ? undefined : { fresh, digests };
    if (!isObject(parsed)) return previous ? undefined : { parsed, fresh, digests };
    for (const piece of reused) {
      const holder = (piece.item === undefined ? parsed : parsed[piece.key]) as Record<string | number, Json> | undefined;
      const slot = piece.item ?? piece.key;
      if (!holder || typeof holder !== "object" || holder[slot] !== 0) return undefined;
      holder[slot] = piece.value;
    }
    const earlier = new Map(previous?.pieces.map((piece) => [`${piece.key}/${piece.item ?? ""}`, piece]));

    // Walk the text as JSON.stringify writes the refs form back out (`expand`):
    // every piece not taken from the earlier request, and everything between
    // the pieces, is checked now, while the bytes are at hand, against the text
    // it must rebuild to.
    let pos = 0;
    let failed = false;
    const expect = (part: string) => {
      if (!failed && text.startsWith(part, pos)) pos += part.length;
      else failed = true;
    };
    let next = 0;
    const pieces: Piece[] = [];
    const piece = (key: string, item: number | undefined, value: Json, put: (value: Json) => void): Json => {
      const shared = reused[next];
      if (shared && shared.key === key && shared.item === item && shared.start === pos) {
        next++;
        pos = shared.end;
        pieces.push(shared);
        return shared.ref;
      }
      // The same piece at a new place (the tools after a longer conversation): the same text is the same value.
      const same = earlier.get(`${key}/${item ?? ""}`);
      if (same && delimited(previous!.text[same.start]) && text.startsWith(previous!.text.slice(same.start, same.end), pos)) {
        const start = pos;
        pos += same.end - same.start;
        put(same.value);
        pieces.push({ ...same, start, end: pos });
        return same.ref;
      }
      const lifted = item === undefined ? { message: value } : liftCacheMarks(value);
      const json = JSON.stringify(lifted.message);
      // One hash: the block id is a prefix of the digest the clash check compares.
      const digest = sha256(json);
      const id = digest.slice(7, 23);
      const known = this.blocks.get(id) ?? digests.get(id);
      if (known !== undefined && known !== digest) failed = true;
      if (!this.blocks.has(id) && !fresh.has(id)) fresh.set(id, lifted.message);
      digests.set(id, digest);
      const ref: Record<string, Json> = lifted.marks ? { $block: id, cache_control: lifted.marks, ...(lifted.textAsPart ? { textAsPart: lifted.textAsPart } : {}) } : { $block: id };
      const start = pos;
      expect(lifted.marks ? JSON.stringify(restoreCacheMarks(lifted.message, ref)) : json);
      pieces.push({ key, item, start, end: pos, value, ref });
      return ref;
    };

    const body: Record<string, Json> = {};
    expect("{");
    let first = true;
    for (const [key, value] of Object.entries(parsed)) {
      // Not an own key once assigned, so it could not be written back out.
      if (key === "__proto__") failed = true;
      if (!first) expect(",");
      first = false;
      expect(JSON.stringify(key) + ":");
      if ((key === "messages" || key === "input") && Array.isArray(value)) {
        expect("[");
        body[key] = value.map((item: Json, i: number) => {
          if (i) expect(",");
          return piece(key, i, item, (same) => (value[i] = same));
        });
        expect("]");
      } else if (key === "system" || key === "instructions" || key === "tools") {
        body[key] = piece(key, undefined, value, (same) => ((parsed as Record<string, Json>)[key] = same));
      } else {
        body[key] = value;
        expect(JSON.stringify(value));
      }
      if (failed) break;
    }
    expect("}");
    if (failed || pos !== text.length || next !== reused.length) return previous ? undefined : { parsed, fresh, digests };
    this.previous = { text, pieces };
    return { parsed, body, fresh, digests };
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
