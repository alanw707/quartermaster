import { appendFileSync, closeSync, createReadStream, mkdirSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { observeAppend } from "./session-index.ts";
import { sessionsDir } from "./paths.ts";
import { withContinueClaim } from "./handoff-claim.ts";
import { runningIn } from "./running-mark.ts";
import { continuesEarlier } from "./requests.ts";
import type { SessionEvent } from "./session-types.ts";

/**
 * The session record: one append-only JSONL file per session, and the source
 * of truth for everything that happened in it (ADR-0003). Its event type lives
 * in session-types.ts.
 */
export type { SessionEvent };

export function newSessionId(): string {
  // UTC start time, then a random suffix so sessions started in the same
  // second (a chief starting several workers) do not collide. Sorts by start
  // time in a folder listing and is safe as a Windows file name.
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  const suffix = crypto.randomUUID().replace(/-/g, "").slice(0, 6);
  return `${stamp}-${suffix}`;
}

export class SessionRecord {
  readonly path: string;
  private seq: number;

  /**
   * A new record, or, with `nextSeq`, an existing one reopened to be appended
   * to (a continued session, ticket 06): its next event is numbered `nextSeq`.
   * Nothing already in the file is ever rewritten (ADR-0003).
   */
  constructor(readonly sessionId: string, nextSeq = 0) {
    this.seq = nextSeq;
    mkdirSync(sessionsDir(), { recursive: true });
    this.path = join(sessionsDir(), `${sessionId}.jsonl`);
  }

  /**
   * Append one event. The write is synchronous on purpose: when this returns,
   * the line is in the file, so callers may act on the event.
   */
  append(type: string, fields: Record<string, unknown> = {}): SessionEvent {
    const event: SessionEvent = { seq: this.seq, time: new Date().toISOString(), type, ...fields };
    this.persist([event]);
    return event;
  }

  /** A resumed request can introduce thousands of blocks. Avoid opening the file once per block. */
  appendBlocks(blocks: ReadonlyMap<string, unknown>): void {
    let batch: SessionEvent[] = [];
    for (const [id, value] of blocks) {
      batch.push({ seq: this.seq + batch.length, time: new Date().toISOString(), type: "block", id, value });
      if (batch.length === 256) {
        this.persist(batch);
        batch = [];
      }
    }
    if (batch.length) this.persist(batch);
  }

  private persist(events: SessionEvent[]): void {
    const lines = events.map(event => JSON.stringify(event) + "\n").join("");
    observeAppend(this.path, () => appendFileSync(this.path, lines));
    this.seq += events.length;
    this.unheard.push(...events);
    this.notify();
  }

  private readonly watchers = new Set<(event: SessionEvent) => void>();
  /** Events in the file that not every watcher has heard yet, in file order. */
  private readonly unheard: SessionEvent[] = [];
  private notifying = false;

  /**
   * Tell the watchers about `event`. A watcher may append in turn (the budget's
   * `budget_settled` after the `request_failed` that caused it): that event is
   * in the file at once, but heard only after every watcher has heard this
   * one, so each watcher hears the events in the order they are in the file.
   * A watcher that throws does not keep the others from hearing; the first
   * error is thrown once every event has been heard.
   */
  private notify(): void {
    if (this.notifying) return;
    this.notifying = true;
    let failure: { error: unknown } | undefined;
    try {
      for (let next = this.unheard.shift(); next; next = this.unheard.shift()) {
        for (const watcher of this.watchers) {
          try {
            watcher(next);
          } catch (error) {
            failure ??= { error };
          }
        }
      }
    } finally {
      this.notifying = false;
    }
    if (failure) throw failure.error;
  }

  /**
   * Hear each event as it is appended, once it is in the file (the app's
   * session list marks a session that changed files this turn, milestone
   * eight ticket 08). Returns the function that stops listening.
   */
  watch(listener: (event: SessionEvent) => void): () => void {
    this.watchers.add(listener);
    return () => this.watchers.delete(listener);
  }
}

/**
 * A session's events. A process that died part-way through an append leaves
 * an incomplete last line; it is left out and `notice` is told, by default on
 * stderr. Any other line that cannot be read is a damaged record and throws.
 */
export function readEvents(path: string): SessionEvent[] {
  return readRecord(path, (text) => console.error(text));
}

/** A line other than the last cannot be read: the record cannot be trusted. */
export class DamagedRecordError extends Error {
  constructor(
    readonly path: string,
    /** The damaged line, counted from 1. */
    readonly line: number,
    reason: string,
  ) {
    super(`the session record ${path} is damaged at line ${line}: ${reason}`);
  }
}

/** `readEvents` with the notice about an incomplete last line sent to `notice`. */
export function readRecord(path: string, notice: (text: string) => void): SessionEvent[] {
  return readLines(path, recordParser(path, notice));
}

/** Up to `count` whole lines from the start of a file, read a piece at a time rather than whole. */
export function firstLines(path: string, count: number, maxBytes = Infinity): string[] {
  const file = openSync(path, "r");
  try {
    const piece = Buffer.alloc(64 * 1024);
    const pieces: Buffer[] = [];
    let newlines = 0;
    while (newlines < count) {
      const read = readSync(file, piece);
      if (!read) break;
      const got = Buffer.from(piece.subarray(0, read));
      if (pieces.length * piece.length + read > maxBytes) throw Error("Record header too large");
      pieces.push(got);
      for (let i = got.indexOf(10); i >= 0 && newlines < count; i = got.indexOf(10, i + 1)) newlines++;
    }
    return Buffer.concat(pieces).toString("utf8").split("\n", count);
  } finally {
    closeSync(file);
  }
}

/** Read a continuation record without retaining older captured request bodies. */
export function readContinuationRecord(path: string, notice: (text: string) => void): SessionEvent[] {
  return readLines(path, recordParser(path, notice, true));
}

/**
 * Feed a file's lines to `parser` a megabyte at a time, so a large record is
 * never held whole as one string beside its events. Only whole lines are
 * decoded, so a UTF-8 character split across two reads stays whole.
 */
function readLines(path: string, parser: ReturnType<typeof recordParser>): SessionEvent[] {
  const fd = openSync(path, "r");
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  const parts: Buffer[] = [];
  try {
    for (;;) {
      const read = readSync(fd, buffer, 0, buffer.length, null);
      if (read === 0) break;
      const chunk = buffer.subarray(0, read);
      let start = 0;
      for (let end = chunk.indexOf(10); end !== -1; end = chunk.indexOf(10, start)) {
        const piece = chunk.subarray(start, end);
        parser.line((parts.length ? Buffer.concat([...parts, piece]) : piece).toString("utf8"));
        parts.length = 0;
        start = end + 1;
      }
      if (start < chunk.length) parts.push(Buffer.from(chunk.subarray(start)));
    }
  } finally {
    closeSync(fd);
  }
  if (parts.length) parser.line(Buffer.concat(parts).toString("utf8"));
  return parser.finish();
}

/** Read a historical record in chunks without blocking the server on disk I/O. */
export async function readRecordAsync(path: string, notice: (text: string) => void): Promise<SessionEvent[]> {
  const parser = recordParser(path, notice);
  // A captured request can span many chunks. Scan each byte once and decode
  // only whole lines, including UTF-8 characters split across chunk boundaries.
  const parts: Buffer[] = [];
  for await (const chunk of createReadStream(path, { highWaterMark: 1024 * 1024 })) {
    let start = 0;
    for (let end = chunk.indexOf(10); end !== -1; end = chunk.indexOf(10, start)) {
      const piece = chunk.subarray(start, end);
      parser.line((parts.length ? Buffer.concat([...parts, piece]) : piece).toString("utf8"));
      parts.length = 0;
      start = end + 1;
    }
    if (start < chunk.length) parts.push(chunk.subarray(start));
  }
  if (parts.length) parser.line(Buffer.concat(parts).toString("utf8"));
  return parser.finish();
}

function recordParser(path: string, notice: (text: string) => void, compactRequests = false) {
  const events: SessionEvent[] = [];
  const retained: SessionEvent[] = [];
  let number = 0;
  let damaged: { number: number; length: number; message: string } | undefined;
  return {
    line(line: string) {
      number++;
      if (line.length === 0) return;
      if (damaged) throw new DamagedRecordError(path, damaged.number, damaged.message);
      try {
        const event = JSON.parse(line) as SessionEvent;
        if (compactRequests && event.type === "request") {
          // A request that continues earlier ones needs their bodies to rebuild (ADR-0030): they are let go
          // only when a request holds its lists whole, which starts every chain over.
          if (!continuesEarlier(event.body)) {
            for (const prior of retained) prior.body = undefined;
            retained.length = 0;
          }
          retained.push(event);
        }
        events.push(event);
      } catch (error) {
        damaged = { number, length: line.length, message: (error as Error).message };
      }
    },
    finish() {
      if (damaged) notice(
        `qm: the last line of ${path} is incomplete (${damaged.length} characters), most likely because qm stopped while writing it; it was ignored.`,
      );
      return events;
    },
  };
}

/**
 * The `session_end` a record ends on: its last `session_end` when no
 * `session_resumed` follows it. A continued session (ticket 06) is running
 * again from `session_resumed` until its next `session_end`, so it has ended
 * only when this is defined.
 */
export function lastEnd(events: readonly SessionEvent[]): SessionEvent | undefined {
  const last = events.findLast((event) => event.type === "session_end" || event.type === "session_resumed");
  return last?.type === "session_end" ? last : undefined;
}

/** Whether a record event is the drafting message of a Handoff, written by Quartermaster. */
export function isHandoffRequest(event: SessionEvent): boolean {
  return event.type === "user_message" && event.writtenBy === "quartermaster" && event.purpose === "handoff";
}

/** How many times a session was continued after it ended: its `session_resumed` events. */
export function timesContinued(events: readonly SessionEvent[]): number {
  return events.filter((event) => event.type === "session_resumed").length;
}

/** Why an event cannot be appended to a session's record from outside it (`appendToIdleRecord`). */
export class RecordBusy extends Error {}

/**
 * Append one event to the record of a session no process is running (ended,
 * or left by a qm that stopped without ending it), as a decision about it is
 * recorded from outside it: a restore of its changes (milestone eight). A
 * running session's events go through its own `SessionRecord`, so its
 * numbering stays its own; one running here is named by `isRunning`, one in
 * another qm by its running mark. The check and the append run under the
 * continue claim, so no continue starts between them. `fields` may be a
 * function, called under the claim once the checks pass. Throws `RecordBusy`
 * when the session is running or its last line is incomplete (appending
 * after it would leave damage inside the record).
 */
export async function appendToIdleRecord(
  path: string,
  type: string,
  fields: Record<string, unknown> | (() => Record<string, unknown>),
  isRunning?: (sessionId: string) => boolean,
): Promise<SessionEvent> {
  // Fields given as a function are made here, after the checks: the work they describe (a restore's writes) is done only when the event can be recorded.
  const [event] = await appendAllToIdleRecord(path, () => [{ type, fields: typeof fields === "function" ? fields() : fields }], isRunning);
  return event!;
}

/** An event to append: its type and fields. */
export type NewEvent = { type: string; fields: Record<string, unknown> };

/**
 * Append several events at once to the record of a session no process is running, under one claim and
 * the checks `appendToIdleRecord` makes: an accepted worker's changes (milestone ten, ticket 06), each
 * file's `file_changed` and then the `worker_accepted` that sums them up. `make` is called under the
 * claim once the checks pass, and does the work its events describe. Returns the events appended.
 */
export async function appendAllToIdleRecord(path: string, make: () => readonly NewEvent[], isRunning?: (sessionId: string) => boolean): Promise<SessionEvent[]> {
  const sessionIdOf = (events: readonly SessionEvent[]) => String(events.find((event) => event.type === "session_start")?.sessionId ?? "");
  // `session_start` is a record's first line, so only that is read before the claim.
  const id = sessionIdOfFirstLine(path) || sessionIdOf(readRecord(path, () => {}));
  if (!id) throw new RecordBusy(`the record ${path} has no session_start`);
  return withContinueClaim(id, () => {
    let torn = false;
    const events = readRecord(path, () => {
      torn = true;
    });
    if (torn) throw new RecordBusy(`the last line of ${path} is incomplete, so nothing can be appended to it`);
    const holder = lastEnd(events) ? undefined : runningIn(id);
    if (isRunning?.(id) || holder !== undefined) {
      throw new RecordBusy(`session ${id} is running${holder !== undefined ? ` (process ${holder})` : ""}; its record is written by that session`);
    }
    const record = new SessionRecord(id, (events.at(-1)?.seq ?? -1) + 1);
    return make().map(({ type, fields }) => record.append(type, fields));
  });
}

/** The session id in a record's first line when that is its `session_start`; empty otherwise. */
function sessionIdOfFirstLine(path: string): string {
  try {
    const first = JSON.parse(firstLines(path, 1)[0] ?? "") as SessionEvent | null;
    return first?.type === "session_start" && typeof first.sessionId === "string" ? first.sessionId : "";
  } catch {
    return "";
  }
}
