import type { RunnerEventListener } from "./events.ts";
import { connect, type ProviderName } from "./gateway.ts";
import { DEFAULT_PERMISSION_LEVEL, isPermissionLevel, type PermissionLevel } from "./permissions.ts";
import { readEvents, type SessionEvent } from "./record.ts";
import { findRecord } from "./reprint.ts";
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

/** The drafting instruction: the user message of a Handoff's drafting turn. */
export const HANDOFF_INSTRUCTION = `This session is ending. Write a Handoff: a document from which a fresh session, with no access to this conversation, can continue the same work.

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
 * Ask a running session for its Handoff. Runs the drafting turn as a normal
 * turn of the session (streamed, costed, warned about, its request recorded),
 * its message marked as written by Quartermaster. When the turn gives a reply,
 * the record gets `handoff` and then `session_end` `"handoff"`, and the
 * Handoff is returned. When the turn fails, is interrupted or replies with no
 * text, nothing more is recorded, the session stays open, and the result is
 * undefined.
 */
export async function requestHandoff(session: Session): Promise<Handoff | undefined> {
  if (session.ended) throw new Error(`session ${session.record.sessionId} has ended; a Handoff cannot be drafted`);
  const marker = { writtenBy: "quartermaster", purpose: "handoff", instructionVersion: HANDOFF_INSTRUCTION_VERSION } as const;
  const ok = await session.turn(HANDOFF_INSTRUCTION, marker);
  const text = ok ? session.lastReply()?.trim() : undefined;
  if (!text) return undefined;
  session.record.append("handoff", { text, drafted: "model", instructionVersion: HANDOFF_INSTRUCTION_VERSION });
  session.end("handoff");
  return handoffOf(readEvents(session.record.path));
}

/** A session's Handoff, from its events alone; undefined when it has none. */
export function handoffOf(events: readonly SessionEvent[]): Handoff | undefined {
  const start = events.find((event) => event.type === "session_start");
  const handoff = events.findLast((event) => event.type === "handoff");
  if (!start || !handoff) return undefined;
  const permissionLevel = String(start.permissionLevel);
  return {
    sessionId: String(start.sessionId),
    text: String(handoff.text),
    drafted: handoff.drafted === "rules" ? "rules" : "model",
    instructionVersion: Number(handoff.instructionVersion),
    provider: start.provider as ProviderName,
    model: String(start.model),
    cwd: String(start.cwd),
    permissionLevel: isPermissionLevel(permissionLevel) ? permissionLevel : DEFAULT_PERMISSION_LEVEL,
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
 * `GatewayError` when the provider cannot be reached (no credentials).
 */
export async function startFromHandoff(
  handoff: Handoff,
  options: StartFromHandoff,
): Promise<{ session: Session; firstTurn: Promise<boolean> }> {
  const text = options.text ?? handoff.text;
  const connection = await connect(options.provider ?? handoff.provider, options.model ?? handoff.model);
  const toolOutputCap = options.toolOutputCap ?? handoff.toolOutputCap;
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
