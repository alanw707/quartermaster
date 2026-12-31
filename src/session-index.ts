import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { qmHome, sessionsDir } from "./paths.ts";
import type { SessionEvent } from "./session-types.ts";

type Span = { start: number; end: number; kind: "block" | "list" | "other" | "request"; header?: SessionEvent };
export type SessionIndex = {
  revision: string; size: number; complete: boolean; strict: boolean; unreadableLines: number;
  facts: SessionEvent[]; spans: Span[]; digest: string;
};

export const LARGE_RECORD_BYTES = 8 * 1024 * 1024;

type Revision = { identity: string; size: number; modified: string; changed: string };
export function parseRevision(value: string): Revision {
  const [dev, ino, birth, size, modified, changed] = value.split(":");
  return { identity: [dev, ino, birth].join(":"), size: Number(size), modified: modified!, changed: changed! };
}

function serializeRevision({ identity, size, modified, changed }: Revision) {
  return [identity, size, modified, changed].join(":");
}

export function recordRevision(path: string): string {
  const s = statSync(path, { bigint: true });
  return serializeRevision({ identity: [s.dev, s.ino, s.birthtimeNs].join(":"), size: Number(s.size),
    modified: String(s.mtimeNs), changed: String(s.ctimeNs) });
}

// A disposable local cache; its version goes up when what an index holds changes (v5: specialist outcomes and denied calls). Never store prompts, transcripts, request bodies or blocks.
function location(path: string) {
  return join(qmHome(), "cache", "history-v5", Bun.SHA256.hash(path, "hex") + ".json");
}

export function discardIndex(path: string) {
  witnesses.delete(path);
  if (dirname(path) !== sessionsDir()) return;
  try { unlinkSync(location(path)); } catch { /* absent or read-only */ }
}

export function loadIndex(path: string): SessionIndex | undefined {
  if (dirname(path) !== sessionsDir()) return;
  try {
    const file = location(path);
    if (!existsSync(file)) return;
    const data = readFileSync(file, "utf8");
    const json = data.slice(64);
    if (Bun.SHA256.hash(json, "hex") === data.slice(0, 64)) return JSON.parse(json);
  } catch { /* rebuild from the original */ }
}

function save(path: string, index: SessionIndex) {
  if (dirname(path) !== sessionsDir()) return;
  const file = location(path);
  const tmp = file + "." + crypto.randomUUID();
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const json = JSON.stringify(index);
    writeFileSync(tmp, Bun.SHA256.hash(json, "hex") + json, { mode: 0o600 });
    if (recordRevision(path) === index.revision) renameSync(tmp, file);
    else unlinkSync(tmp);
  } catch {
    try { unlinkSync(tmp); } catch { /* a read-only cache must not prevent opening a session */ }
  }
}

function readAt(fd: number, offset: number, size: number) {
  const data = Buffer.allocUnsafe(size);
  for (let pos = 0; pos < size;) {
    const n = readSync(fd, data, pos, size - pos, offset + pos);
    if (!n) throw new Error("Session changed while reading");
    pos += n;
  }
  return data;
}

const listTypes = new Set(["session_start", "model_changed", "turn_usage", "user_message", "assistant_message", "web_search", "suggestion", "request_retry", "request_failed"]);
const chunk = 2 ** 20;

// A live writer can prove that the only changes since a scan were its own
// appends. Keep the running digest in memory only, bounded independently of
// the transcript cache. External writes always require prefix verification.
type Witness = { base: string; latest: string; hash: Bun.CryptoHasher };
const witnesses = new Map<string, Witness>();

export function observeAppend(path: string, write: () => void) {
  const witness = witnesses.get(path);
  if (!witness) return write();
  witnesses.delete(path);
  let matches = false;
  try { matches = recordRevision(path) === witness.latest; } catch { /* replaced */ }
  write();
  if (matches) {
    try {
      witness.latest = recordRevision(path);
      witnesses.set(path, witness);
    } catch { /* cache state must never affect the write */ }
  }
}

// Read bounded chunks. When another process grew a log, verify the old bytes
// before extending its index so a rewrite followed by growth cannot hide damage.
export function buildIndex(path: string, revision: string, fact: (event: SessionEvent) => SessionEvent | undefined, old = loadIndex(path)) {
  const { size, identity } = parseRevision(revision);
  let hash = new Bun.CryptoHasher("sha256");
  const witness = witnesses.get(path);
  let prefixBytes = 0;
  const fd = openSync(path, "r");
  try {
    let start = 0;
    if (old?.complete && old.strict && old.size < size &&
        parseRevision(old.revision).identity === identity) {
      if (witness?.base === old.revision && witness.latest === revision) {
        hash = witness.hash.copy();
        start = old.size;
      } else {
        prefixBytes = old.size;
        for (let at = 0; at < old.size; at += chunk) hash.update(readAt(fd, at, Math.min(chunk, old.size - at)));
        if (hash.copy().digest("hex") === old.digest) start = old.size;
        else hash = new Bun.CryptoHasher("sha256");
      }
    }
    const index: SessionIndex = { revision, size, complete: false, strict: true, unreadableLines: 0,
      facts: start ? old!.facts.slice() : [], spans: start ? old!.spans.slice() : [], digest: "" };
    let titled = index.facts.some(e => e.type === "user_message");
    let lineStart = start;
    const pieces: Buffer[] = [];
    const visit = (piece: Buffer, end: number) => {
      const line = pieces.length ? Buffer.concat([...pieces, piece]) : piece;
      pieces.length = 0;
      const offset = lineStart;
      lineStart = end;
      if (!line.length) return;
      let e: SessionEvent;
      try {
        e = JSON.parse(line.toString("utf8"));
        if (e == null) throw new Error("Invalid event");
      } catch {
        index.strict = false;
        if (line.toString("utf8").trim()) index.unreadableLines++;
        return;
      }
      if (e.type === "request") {
        const { type, seq, time, index: number, byteLength, purpose } = e;
        index.spans.push({ start: offset, end, kind: "request", header: { type, seq, time, index: number, byteLength, ...(purpose === undefined ? {} : { purpose }) } });
        return;
      }
      const kind = e.type === "block" ? "block" : listTypes.has(e.type) ? "list" : "other";
      const last = index.spans.at(-1);
      if (last?.kind === kind && last.end === offset && end - last.start <= chunk) {
        index.spans[index.spans.length - 1] = { ...last, end };
      } else index.spans.push({ start: offset, end, kind });
      const event = fact(e);
      if (event) {
        // The title and the latest message, never the ones between.
        if (titled && e.type === "user_message") {
          const at = index.facts.findLastIndex(f => f.type === "user_message");
          if (at !== index.facts.findIndex(f => f.type === "user_message")) index.facts.splice(at, 1);
        }
        index.facts.push(event);
        if (e.type === "user_message") titled = true;
      }
    };
    for (let pos = start; pos < size; pos += chunk) {
      const data = readAt(fd, pos, Math.min(chunk, size - pos));
      hash.update(data);
      let i = 0;
      for (let j = data.indexOf(10); j >= 0; j = data.indexOf(10, i)) {
        visit(data.subarray(i, j), pos + j + 1);
        i = j + 1;
      }
      if (i < data.length) pieces.push(Buffer.from(data.subarray(i)));
    }
    index.complete = !pieces.length;
    if (pieces.length) visit(Buffer.alloc(0), size);
    if (index.complete && index.strict && size >= chunk) {
      if (witnesses.size >= 32) witnesses.delete(witnesses.keys().next().value!);
      witnesses.set(path, { base: revision, latest: revision, hash: hash.copy() });
    }
    index.digest = hash.digest("hex");
    save(path, index);
    return { index, parsedBytes: size - start, readBytes: prefixBytes + size - start };
  } finally { closeSync(fd); }
}

export type Projection = "history" | "request-list" | { request: number } | { savings: number | undefined };

/** Read only the spans needed by this view. Resolve request bodies on access,
 * while the descriptor is open, including any prior request used for comparison. */
export function project<T>(path: string, index: SessionIndex, mode: Projection, use: (events: SessionEvent[], bytes: number) => T): T | undefined {
  if (!index.strict || index.revision !== recordRevision(path)) return;
  const fd = openSync(path, "r");
  try {
    const events: SessionEvent[] = [];
    let bytes = 0;
    const detail = typeof mode === "object" && "request" in mode;
    const savings = typeof mode === "object" && "savings" in mode;
    // Keep only the currently accessed request. A full report walks many
    // turns, but never needs every parsed request body resident together.
    let current: { start: number; event: SessionEvent } | undefined;
    const target = detail ? index.spans.find(s => s.header?.index === mode.request)?.start : undefined;
    for (const span of index.spans) {
      const { kind, start, end, header } = span;
      if (header) {
        if (mode === "history") continue;
        if (savings && header.index === mode.savings) { events.push(header); break; }
        if (!detail) events.push(header);
        else {
          // rebuildRequest reads hash before encoding and body. Never expose these lazy events outside use().
          const request = () => {
            if (current?.start !== start) current = { start, event: JSON.parse(readAt(fd, start, end - start).toString("utf8")) };
            return current.event;
          };
          const lazy = { ...header };
          for (const name of ["hash", "encoding", "body", "acceptsImages"]) Object.defineProperty(lazy, name, { get: () => request()![name] });
          events.push(lazy);
        }
        continue;
      }
      if (kind === "block" && (!detail || target === undefined || start >= target)) continue;
      if (kind === "other" && mode === "request-list") continue;
      const data = readAt(fd, start, end - start);
      bytes += data.length;
      for (const line of data.toString("utf8").split("\n")) if (line) events.push(JSON.parse(line));
    }
    if (detail && bytes > LARGE_RECORD_BYTES) Bun.gc(true);
    const result = use(events, bytes);
    if (index.revision === recordRevision(path)) return result;
  } finally { closeSync(fd); }
}
