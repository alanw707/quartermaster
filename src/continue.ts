import type { RunnerEventListener } from "./events.ts";
import { connect, isProvider } from "./gateway.ts";
import { withContinueClaim } from "./handoff-claim.ts";
import { startedFromHandoffOf } from "./handoff.ts";
import { DamagedRecordError, lastEnd, readContinuationRecord, type SessionEvent } from "./record.ts";
import { recordRevision } from "./session-index.ts";
import { findRecord, ReprintError } from "./reprint.ts";
import { Session, UnusableRecord, type SessionOptions } from "./runner.ts";
import { noExtensions, loadExtensions } from "./extensions.ts";
import { loadSettings } from "./settings.ts";
import { modelInEffect } from "./model-switch.ts";
import { runningIn } from "./running-mark.ts";

/**
 * Continuing an ended session (milestone four, ticket 06): the core operation
 * both clients call, `qm run --continue <session>` and `qm serve`'s
 * `POST /api/sessions/:id/continue`.
 *
 * A session whose record ends in `session_end` for any reason but `handoff`
 * is reopened: the conversation is rebuilt from the record, `session_resumed`
 * is appended, and the session runs on with the model, system prompt, tool
 * definitions, tool output cap, folder and permission level it recorded. The
 * provider connection is made fresh, to the model in effect when it ended:
 * the last `model_changed`'s, else `session_start`'s (ADR-0018). Nothing in
 * the record is rewritten (ADR-0003).
 *
 * Readers treat a session as running again from `session_resumed` until its
 * next `session_end` (`lastEnd`).
 *
 * A session with no `session_end` whose process is gone (running-mark.ts) is
 * recovered the same way: qm crashed, was killed, or the machine went down.
 * Tool calls left without a result are given one saying so, and
 * `session_resumed` carries `recovered: { unanswered }`. A turn cut off
 * that way gets its `turn_usage` then, marked `recovered`, worked out from
 * the turn's recorded messages.
 */

/** Why a session cannot be continued. */
export type CannotContinueReason =
  /** No session has that id (or the prefix fits none, or several). */
  | "unknown"
  /** Its record has no `session_end` after its last start or `session_resumed`, and a process still holds it: running, here or in another qm. */
  | "running"
  /** It ended in a Handoff: a Session Chain stays a chain, so it goes on only through its Handoff (ADR-0002). */
  | "handoff"
  /** Its record cannot be read, or lacks what its requests need. */
  | "damaged";

/** A continue refused. `message` says why and, for a Handoff, how to go on instead. */
export class CannotContinue extends Error {
  constructor(
    readonly reason: CannotContinueReason,
    message: string,
    /** For `handoff`: the session whose Handoff it is, and the session already started from it, if any. */
    readonly handoff?: { sessionId: string; startedSessionId: string | null },
  ) {
    super(message);
  }
}

/** What a client gives to continue a session. */
export type ContinueOptions = {
  onHistory?: (events: readonly SessionEvent[]) => void;
  /** Hears the continued session's events, as `SessionOptions.onEvent`. */
  onEvent: RunnerEventListener;
  coordinate?: SessionOptions["coordinate"];
  onWorker?: SessionOptions["onWorker"];
  readAnswer?: import("./session-phase.ts").ReadAnswer;
  readDesktopAnswer?: SessionOptions["readDesktopAnswer"];
  /** Runs a turn an extension starts, as `SessionOptions.startTurn`. */
  startTurn?: SessionOptions["startTurn"];
  /** Whether the client is running this session itself (`qm serve`'s live sessions), so it is refused as running. */
  isRunning?: (sessionId: string) => boolean;
};

/** A session's record read strictly, with whether its last line is torn and the revision it was read at. */
type ReadForContinue = { events: SessionEvent[]; torn: boolean; revision: string };

/** Read a session's record strictly; `CannotContinue` "damaged" for a damaged one. */
function readForContinue(path: string): ReadForContinue {
  // Taken before the read: an append during it changes the revision, so the read is not reused.
  const revision = recordRevision(path);
  let torn = false;
  try {
    const events = readContinuationRecord(path, () => {
      torn = true;
    });
    return { events, torn, revision };
  } catch (error) {
    if (error instanceof DamagedRecordError) throw new CannotContinue("damaged", error.message);
    throw error;
  }
}

/**
 * A session's record read strictly, checked to be one that may be continued.
 * Throws `CannotContinue` otherwise. `read`: the record as already read, used
 * again when the file has not changed since.
 */
function continuable(path: string, isRunning?: (sessionId: string) => boolean, read?: ReadForContinue): { events: SessionEvent[]; recovering: boolean; read: ReadForContinue } {
  const current = read && read.revision === recordRevision(path) ? read : readForContinue(path);
  const { events, torn } = current;
  const start = events.find((event) => event.type === "session_start");
  const id = String(start?.sessionId ?? path);
  if (!start) throw new CannotContinue("damaged", `the record ${path} has no session_start, so session ${id} cannot be continued`);
  if (isRunning?.(id)) throw new CannotContinue("running", `session ${id} is running; it can be continued once it has ended`);
  const end = lastEnd(events);
  // No end: running in another qm, by its running mark; or left by a qm that stopped without ending it, which is recovered.
  const holder = end ? undefined : runningIn(id);
  if (holder !== undefined) {
    throw new CannotContinue("running", `session ${id} has not ended: it is running, here or in another qm (process ${holder}), so it cannot be continued`);
  }
  if (end?.reason === "handoff" || events.some(e => e.type === "handoff" && e.liveSuccessor)) {
    // For the message only: who goes on from here, as this process knows it.
    const started = startedFromHandoffOf(id, true) ?? null;
    throw new CannotContinue(
      "handoff",
      started
        ? `session ${id} ended in a Handoff, which started session ${started}; continue that session instead`
        : `session ${id} ended in a Handoff; start a new session from it with qm run --from ${id}`,
      { sessionId: id, startedSessionId: started },
    );
  }
  // Appending after a torn line would leave it inside the record, where it reads as damage.
  if (torn) throw new CannotContinue("damaged", `the last line of ${path} is incomplete, so session ${id} cannot be continued`);
  return { events, recovering: !end, read: current };
}

/**
 * Continue an ended session. Refused with `CannotContinue` before anything
 * is connected or written; `GatewayError` when the provider cannot be reached
 * (no credentials), in which case nothing is written either. On success the
 * record has `session_resumed` and the returned session waits for its next
 * message, which goes into the same record.
 *
 * Of two continues at once, in one process or two, only one wins: the check
 * and the `session_resumed` write run under the continue claim
 * (handoff-claim.ts), and the other then finds the session running.
 */
export async function continueSession(session: string, options: ContinueOptions): Promise<Session> {
  let path: string;
  try {
    path = findRecord(session);
  } catch (error) {
    if (error instanceof ReprintError) throw new CannotContinue("unknown", error.message);
    throw error;
  }
  // Refused before connecting, so a refusal costs nothing...
  const { events, read } = continuable(path, options.isRunning);
  const start = events.find((event) => event.type === "session_start")!;
  const id = String(start.sessionId);
  const inEffect = modelInEffect(events);
  const provider = String(inEffect.provider);
  if (!isProvider(provider)) throw new CannotContinue("damaged", `the record of session ${id} names an unknown provider "${provider}"`);
  // A fresh connection, to the model in effect when the session ended (ADR-0018), measured against the
  // context limit it recorded with it.
  const reached = await connect(provider, String(inEffect.model));
  const connection = inEffect.contextLimit ? { ...reached, contextLimit: inEffect.contextLimit } : reached;
  // Its extensions, as they are now: a tool the record names must still be registered.
  const settings = loadSettings(start.chatOnly ? undefined : String(start.cwd));
  const extensions = start.chatOnly ? noExtensions(id) : await loadExtensions({ cwd: String(start.cwd), settings, model: String(inEffect.model), sessionId: id });
  // ...and checked again under the claim: `new Session` writes `session_resumed`
  // synchronously, so no other continue comes between. The record is read
  // afresh only if it changed since the read above.
  return withContinueClaim(id, () => {
    const { events: current, recovering } = continuable(path, options.isRunning, read);
    options.onHistory?.(current);
    try {
      return new Session({
        connection,
        cwd: String(start.cwd),
        onEvent: options.onEvent,
        coordinate: options.coordinate,
        ...(options.onWorker ? { onWorker: options.onWorker } : {}),
        ...(options.readAnswer ? { readAnswer: options.readAnswer } : {}),
        ...(options.readDesktopAnswer ? { readDesktopAnswer: options.readDesktopAnswer } : {}),
        ...(options.startTurn ? { startTurn: options.startTurn } : {}),
        continuing: current,
        ...(recovering ? { recovering } : {}),
        settings,
        extensions,
      });
    } catch (error) {
      // A record lacking what a request needs (the runner checks before it writes anything).
      if (error instanceof UnusableRecord) throw new CannotContinue("damaged", error.message);
      throw error;
    }
  });
}
