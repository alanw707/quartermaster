import { HandoffAlreadyStarted, handoffOf, startedFromHandoffOf, type Handoff } from "../handoff.ts";
import { body, checkChoice, checkSettings, liveEntry, reachProvider, refusedAs400, runningSession } from "./live-api.ts";
import { NoDraftingFailure, SessionEnded, TurnRunning, type HandoffChoices, type HandoffView, type LiveSessions } from "./live-sessions.ts";
import { openRecord } from "./sessions-api.ts";
import { ApiError, json, type Router } from "./router.ts";

/**
 * Handoffs (ticket 07), the same three core operations `qm run` drives:
 *
 *   POST /api/sessions/:id/handoff         ask a running session for its Handoff, as `/handoff` does; also the retry
 *                                          after a drafting failure → 202 { handoff: "drafting" }. The drafting turn
 *                                          streams as any turn, between `handoff_drafting` and `handoff_ready` (then
 *                                          `session_ended` "handoff") or `handoff_not_drafted`. 404 when not running,
 *                                          409 while a turn runs.
 *   POST /api/sessions/:id/handoff/rules   after a drafting failure, the Handoff built by fixed rules → 200 { handoff };
 *                                          409 unless a drafting failure waits for that choice
 *   GET  /api/sessions/:id/handoff         the session's Handoff → { handoff: HandoffView | null, pending? }:
 *                                          its text, `drafted` "model" or "rules", the old session's settings (the
 *                                          defaults for a start) and `startedSessionId`, the session started from it
 *                                          or null; `pending` is a running session's drafting, or failure awaiting a choice
 *   POST /api/sessions/:id/handoff/start   start a live session from it: { text?, provider?, model?, cwd?, permissionLevel?,
 *                                          thinking?, contextWindow? }, each left out the old session's (`thinking` and
 *                                          `contextWindow` as at POST /api/sessions: left out, the settings' level and the
 *                                          model's default window) → 201 { id, record, session }, its first turn
 *                                          (the text) running. 404 for no Handoff, 400 for a bad setting, 409 with
 *                                          `startedSessionId` when a session has already started from it.
 *
 * The automatic trigger drafts in a running session after the turn that
 * reached `handoff.contextShare`, the same events carrying `trigger`.
 */

/** A Handoff and the session started from it, if any. */
function view(handoff: Handoff): HandoffView {
  return { ...handoff, startedSessionId: startedFromHandoffOf(handoff.sessionId, true) ?? null };
}

/** A session's id and Handoff from its record, opened as the other per-session views open it. `handoff` is undefined when it has none. */
async function handoffOfSession(id: string, live: LiveSessions): Promise<{ sessionId: string; handoff: Handoff | undefined }> {
  const record = await openRecord(id, live, "history");
  try {
    return { sessionId: record.session.id, handoff: handoffOf(record.events) };
  } catch (error) {
    // A record naming an unknown provider or level: damaged, as an unreadable line is.
    throw new ApiError(422, (error as Error).message);
  }
}

/** The Handoff routes above, over the sessions this core runs. */
export function addHandoffRoutes(router: Router, sessions: LiveSessions): void {
  router.get("/api/sessions/:id/handoff", async ({ params }) => {
    const { sessionId, handoff } = await handoffOfSession(params.id!, sessions);
    const pending = sessions.get(sessionId)?.pendingHandoff;
    return json({ handoff: handoff ? view(handoff) : null, ...(pending ? { pending } : {}) });
  });

  router.post("/api/sessions/:id/handoff", ({ params }) => {
    const live = runningSession(sessions, params.id!);
    try {
      if (live.chatOnly) throw new ApiError(409, "Start a project session instead of handing off from chat.");
      live.requestHandoff();
    } catch (error) {
      if (error instanceof SessionEnded || error instanceof TurnRunning) throw new ApiError(409, error.message);
      throw error;
    }
    return json({ handoff: "drafting" }, 202);
  });

  router.post("/api/sessions/:id/handoff/live", async ({ params }) => {
    const source = runningSession(sessions, params.id!);
    try {
      const next = await refusedAs400(() => reachProvider(() => source.transferJobs(sessions)));
      return json({ id: next.id }, 201);
    } catch (error) {
      if (error instanceof TurnRunning || error instanceof HandoffAlreadyStarted) throw new ApiError(409, error.message);
      throw error;
    }
  });

  router.post("/api/sessions/:id/handoff/rules", ({ params }) => {
    const live = runningSession(sessions, params.id!);
    try {
      return json({ handoff: view(live.buildByRules()) });
    } catch (error) {
      if (error instanceof NoDraftingFailure) throw new ApiError(409, error.message);
      throw error;
    }
  });

  router.post("/api/sessions/:id/handoff/start", async ({ request, params }) => {
    const { handoff } = await handoffOfSession(params.id!, sessions);
    if (!handoff) throw new ApiError(404, `session ${params.id} has no Handoff to start from`);
    const fields = await body(request);
    const choices: HandoffChoices = { ...checkSettings(fields, false), ...checkChoice(fields) };
    // The old model belongs to the old provider: another provider needs its model named, as `qm run` asks for one.
    if (choices.provider !== undefined && choices.provider !== handoff.provider && choices.model === undefined) {
      throw new ApiError(400, `name a model of ${choices.provider}`);
    }
    if (fields.text !== undefined) {
      if (typeof fields.text !== "string" || fields.text.trim().length === 0) throw new ApiError(400, "the Handoff text is empty");
      // Ends trimmed, as `qm run` trims the edited text.
      choices.text = fields.text.trim();
    }
    try {
      const live = await refusedAs400(() => reachProvider(() => sessions.startFromHandoff(handoff, choices)));
      return json({ id: live.id, record: live.record, session: liveEntry(live) }, 201);
    } catch (error) {
      if (error instanceof HandoffAlreadyStarted) throw new ApiError(409, error.message, { startedSessionId: error.startedSessionId });
      throw error;
    }
  });
}
