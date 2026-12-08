import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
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
  private seq = 0;

  constructor(readonly sessionId: string) {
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

export function readEvents(path: string): SessionEvent[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as SessionEvent);
}
