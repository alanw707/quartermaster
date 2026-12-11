import { appendFileSync, createReadStream, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sessionsDir } from "./paths.ts";

/**
 * The session record: one append-only JSONL file per session, and the source
 * of truth for everything that happened in it (ADR-0003).
 */
export type SessionEvent = {
  /** Position in the record, from 0. */
  seq: number;
  /** ISO time the event was written. */
  time: string;
  type: string;
  [field: string]: unknown;
};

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
    const event: SessionEvent = { seq: this.seq++, time: new Date().toISOString(), type, ...fields };
    appendFileSync(this.path, JSON.stringify(event) + "\n");
    return event;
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
  const parser = recordParser(path, notice);
  for (const line of readFileSync(path, "utf8").split("\n")) parser.line(line);
  return parser.finish();
}

/** Read a historical record in chunks without blocking the server on disk I/O. */
export async function readRecordAsync(path: string, notice: (text: string) => void): Promise<SessionEvent[]> {
  const parser = recordParser(path, notice);
  let tail = "";
  for await (const chunk of createReadStream(path, { encoding: "utf8" })) {
    const lines = (tail + chunk).split("\n");
    tail = lines.pop()!;
    for (const line of lines) parser.line(line);
  }
  parser.line(tail);
  return parser.finish();
}

function recordParser(path: string, notice: (text: string) => void) {
  const events: SessionEvent[] = [];
  let number = 0;
  let damaged: { number: number; length: number; message: string } | undefined;
  return {
    line(line: string) {
      number++;
      if (line.length === 0) return;
      if (damaged) throw new DamagedRecordError(path, damaged.number, damaged.message);
      try {
        events.push(JSON.parse(line) as SessionEvent);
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

/** How many times a session was continued after it ended: its `session_resumed` events. */
export function timesContinued(events: readonly SessionEvent[]): number {
  return events.filter((event) => event.type === "session_resumed").length;
}
