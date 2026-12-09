import { closeSync, openSync, readSync } from "node:fs";
import type { RunnerEventListener } from "./events.ts";
import { connect, isProvider, type ProviderName } from "./gateway.ts";
import { isPermissionLevel, type PermissionLevel } from "./permissions.ts";
import { readEvents, type SessionEvent } from "./record.ts";
import { findRecord } from "./reprint.ts";
import { recordPaths } from "./sessions.ts";
import { Session } from "./runner.ts";

/**
 * Handoffs (ADR-0002, amended 2026-12-08): the core operations both clients
 * call. `qm run` and `qm serve` drive these three and nothing else:
 *
 * - `requestHandoff`: the session's own model drafts the Handoff in a last
 *   turn; the record gets `handoff` and then `session_end` `"handoff"`.
 * - `readHandoff` / `handoffOf`: a session's Handoff, read from its record.
 * - `startFromHandoff`: a new session whose record starts with `started_from`
 *   and whose first message is the Handoff text alone.
 */

/** Recorded with the drafting turn and in the `handoff` event. Raise it whenever the instruction's text changes. */
export const HANDOFF_INSTRUCTION_VERSION = 1;

/**
 * Added to the `user_message` event of a message Quartermaster wrote in the
 * developer's place: the Handoff drafting instruction, with its version.
 * Recorded only; never sent to the provider.
 */
export type WrittenByQuartermaster = { writtenBy: "quartermaster"; purpose: "handoff"; instructionVersion: number };

/** Whether a record event is the drafting message of a Handoff, written by Quartermaster. */
export function isHandoffRequest(event: SessionEvent): boolean {
  return event.type === "user_message" && event.writtenBy === "quartermaster" && event.purpose === "handoff";
}

/** The drafting instruction: the user message of a Handoff's drafting turn. */
export const HANDOFF_INSTRUCTION = `This session is ending. Write a Handoff: a document from which a fresh session, which sees nothing of this one, can continue the same work.

Reply with the Handoff as text only. Do not call any tools, and do not add anything before or after it.

Use exactly these sections, in this order, each as a level-two Markdown heading:

## Goal
What the work is for and what done looks like.

## Done so far
What has been done and found, with enough detail not to redo it.

## Decisions made
Each decision taken and why, so it is not reopened.

## Files involved
Each file read, written or edited that matters, with a word on its part in the work.

## Next steps
What to do next, in order.

## Open questions
What is still unknown or waiting on the developer.

Write "None." under a section with nothing in it. Be concise: the Handoff is the whole of what the next session starts from.`;

/** How a Handoff's text was made: drafted by the session's model, or built from the record by fixed rules (ticket 05). */
export type Drafted = "model" | "rules";

/** A session's Handoff, and what a new session started from it defaults to (the old session's settings). */
export type Handoff = {
  /** The session the Handoff ended. */
  sessionId: string;
  text: string;
  drafted: Drafted;
  instructionVersion: number;
  provider: ProviderName;
  model: string;
  cwd: string;
  permissionLevel: PermissionLevel;
  toolOutputCap?: number;
};

/**
 * What asking for a Handoff came to. Without one, nothing more was recorded
 * and the session is still open; `reason` says why, so a client can offer
 * what fits (ticket 05: the rule-built fallback, retry, or carry on).
 */
export type HandoffRequest =
  | { ok: true; handoff: Handoff }
  | {
      ok: false;
      /** The drafting request failed (`failed`), Ctrl+C stopped the turn (`interrupted`), or the reply had no text (`no_text`). */
      reason: "failed" | "interrupted" | "no_text";
    };

/**
 * Ask a running session for its Handoff. Runs the drafting turn as a normal
 * turn of the session (streamed, costed, warned about, its request recorded),
 * its message marked as written by Quartermaster. When the turn gives a reply,
 * the record gets `handoff` and then `session_end` `"handoff"`, and the
 * Handoff is returned as read back from the record.
 */
export async function requestHandoff(session: Session): Promise<HandoffRequest> {
  if (session.ended) throw new Error(`session ${session.record.sessionId} has ended; a Handoff cannot be drafted`);
  const marker: WrittenByQuartermaster = { writtenBy: "quartermaster", purpose: "handoff", instructionVersion: HANDOFF_INSTRUCTION_VERSION };
  const ok = await session.turn(HANDOFF_INSTRUCTION, marker);
  if (session.lastTurnInterrupted) return { ok: false, reason: "interrupted" };
  if (!ok) return { ok: false, reason: "failed" };
  const text = session.lastReply()?.trim();
  if (!text) return { ok: false, reason: "no_text" };
  session.record.append("handoff", { text, drafted: "model", instructionVersion: HANDOFF_INSTRUCTION_VERSION });
  session.end("handoff");
  return { ok: true, handoff: handoffOf(readEvents(session.record.path))! };
}

/**
 * A session's Handoff, from its events alone; undefined when it has none.
 * Throws when the record's `session_start` names no known provider or
 * permission level, rather than start a session on settings it did not have.
 */
export function handoffOf(events: readonly SessionEvent[]): Handoff | undefined {
  const start = events.find((event) => event.type === "session_start");
  const handoff = events.findLast((event) => event.type === "handoff");
  if (!start || !handoff) return undefined;
  const provider = String(start.provider);
  const permissionLevel = String(start.permissionLevel);
  const damaged = (what: string) => new Error(`the record of session ${String(start.sessionId)} names an unknown ${what}`);
  if (!isProvider(provider)) throw damaged(`provider "${provider}"`);
  if (!isPermissionLevel(permissionLevel)) throw damaged(`permission level "${permissionLevel}"`);
  return {
    sessionId: String(start.sessionId),
    text: String(handoff.text),
    drafted: handoff.drafted === "rules" ? "rules" : "model",
    instructionVersion: Number(handoff.instructionVersion),
    provider,
    model: String(start.model),
    cwd: String(start.cwd),
    permissionLevel,
    ...(typeof start.toolOutputCap === "number" ? { toolOutputCap: start.toolOutputCap } : {}),
  };
}

/**
 * A past session's Handoff, by its id (or a prefix that fits one session).
 * Undefined when the session has none; throws `ReprintError` when there is no
 * such session.
 */
export function readHandoff(sessionId: string): Handoff | undefined {
  return handoffOf(readEvents(findRecord(sessionId)));
}

/**
 * A start from a Handoff that has already started a session: a Handoff starts
 * at most one (ADR-0002, amended). Thrown by `startFromHandoff`; the serve API
 * is to answer it with 409 (ticket 07).
 */
export class HandoffAlreadyStarted extends Error {
  constructor(
    /** The session whose Handoff it is. */
    readonly sessionId: string,
    /** The session already started from it. */
    readonly startedSessionId: string,
  ) {
    super(`the Handoff of session ${sessionId} has already started session ${startedSessionId}`);
  }
}

/**
 * The session started from this session's Handoff, if any: found by scanning
 * every record for a `started_from` naming it, since the old record never
 * names its successor. The runner writes `started_from` as a record's second
 * event, so only each record's first two lines are read.
 */
export function startedFromHandoffOf(sessionId: string): string | undefined {
  for (const path of recordPaths()) {
    const [first, second] = firstLines(path, 2).map(parseEvent);
    if (first && second?.type === "started_from" && second.sessionId === sessionId) return String(first.sessionId);
  }
  return undefined;
}

/** Up to `count` whole lines from the start of a file, read a piece at a time rather than whole. */
function firstLines(path: string, count: number): string[] {
  const file = openSync(path, "r");
  try {
    const piece = Buffer.alloc(64 * 1024);
    const pieces: Buffer[] = [];
    let newlines = 0;
    for (let read = readSync(file, piece); read > 0 && newlines < count; read = readSync(file, piece)) {
      const got = Buffer.from(piece.subarray(0, read));
      pieces.push(got);
      for (const byte of got) if (byte === 0x0a) newlines++;
    }
    return Buffer.concat(pieces).toString("utf8").split("\n", count);
  } finally {
    closeSync(file);
  }
}

/** A record line as an event, or undefined when it is not one (an incomplete or damaged line). */
function parseEvent(line: string): SessionEvent | undefined {
  try {
    return JSON.parse(line) as SessionEvent;
  } catch {
    return undefined;
  }
}

/** Throw `HandoffAlreadyStarted` when a session has already started from this session's Handoff. */
function refuseSecondStart(sessionId: string): void {
  const started = startedFromHandoffOf(sessionId);
  if (started !== undefined) throw new HandoffAlreadyStarted(sessionId, started);
}

/** What a client gives to start from a Handoff. Each setting left out defaults to the old session's. */
export type StartFromHandoff = {
  /** Hears the new session's events, as `SessionOptions.onEvent`. */
  onEvent: RunnerEventListener;
  readAnswer?: (signal?: AbortSignal) => Promise<string | undefined>;
  /** The text to start from, when the developer edited the Handoff (ticket 04). */
  text?: string;
  provider?: ProviderName;
  model?: string;
  cwd?: string;
  permissionLevel?: PermissionLevel;
  toolOutputCap?: number;
};

/**
 * Start a new session from a Handoff. Its record holds `started_from` as the
 * first event after `session_start`; the Handoff text is then sent as its
 * first user message, so its first request is the system prompt, the tool
 * definitions and the Handoff alone. The old record is not touched. Returns
 * the new session at once and its first turn, still running. Throws
 * `HandoffAlreadyStarted` when a session has already started from this
 * Handoff, and `GatewayError` when the provider cannot be reached (no
 * credentials).
 */
export async function startFromHandoff(
  handoff: Handoff,
  options: StartFromHandoff,
): Promise<{ session: Session; firstTurn: Promise<boolean> }> {
  // Refused before connecting, so a refusal costs nothing...
  refuseSecondStart(handoff.sessionId);
  const text = options.text ?? handoff.text;
  const connection = await connect(options.provider ?? handoff.provider, options.model ?? handoff.model);
  const toolOutputCap = options.toolOutputCap ?? handoff.toolOutputCap;
  // ...and checked again after it: `new Session` writes `started_from` synchronously,
  // so no other start in this process (two `qm serve` requests) can come between
  // this scan and that write. Starts in two processes at once are not guarded.
  refuseSecondStart(handoff.sessionId);
  const session = new Session({
    connection,
    cwd: options.cwd ?? handoff.cwd,
    permissionLevel: options.permissionLevel ?? handoff.permissionLevel,
    onEvent: options.onEvent,
    ...(options.readAnswer ? { readAnswer: options.readAnswer } : {}),
    ...(toolOutputCap !== undefined ? { toolOutputCap } : {}),
    startedFrom: { sessionId: handoff.sessionId, text },
  });
  return { session, firstTurn: session.turn(text) };
}
