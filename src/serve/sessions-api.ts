import { conversation } from "../conversation.ts";
import { DamagedRecordError, readRecord, type SessionEvent } from "../record.ts";
import { findRecord, ReprintError } from "../reprint.ts";
import { costReport, listEntry, sessionList, summarise } from "../sessions.ts";
import { ApiError, json, type Router } from "./router.ts";

/**
 * Past sessions:
 *
 *   GET /api/sessions             the session list, as `qm sessions`
 *   GET /api/sessions/:id         one session and its conversation
 *   GET /api/sessions/:id/cost    its per-turn cost table, as `qm cost`
 *
 * `:id` is a session id or a prefix that fits only one session.
 */
export function addSessionRoutes(router: Router): void {
  router.get("/api/sessions", () => json(sessionList()));

  router.get("/api/sessions/:id", ({ params }) => {
    const record = openRecord(params.id!);
    return json({
      session: listEntry(record.summary),
      ...(record.notice ? { notice: record.notice } : {}),
      conversation: conversation(record.events),
    });
  });

  router.get("/api/sessions/:id/cost", ({ params }) => {
    const record = openRecord(params.id!);
    return json(costReport(record.summary));
  });
}

/**
 * A session's record, read strictly: an incomplete last line is left out
 * with a notice; any other unreadable line is a damaged record, answered
 * with 422 and the line, and nothing from the record is shown.
 */
export function openRecord(id: string): { events: SessionEvent[]; notice?: string; summary: ReturnType<typeof summarise> } {
  // A session id is letters, digits and dashes; anything else (a path) is no session.
  if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new ApiError(404, `no session "${id}"`);
  let path: string;
  try {
    path = findRecord(id);
  } catch (error) {
    if (error instanceof ReprintError) throw new ApiError(404, error.message);
    throw error;
  }
  let notice: string | undefined;
  let events: SessionEvent[];
  try {
    events = readRecord(path, (text) => {
      notice = text.replace(/^qm: /, "");
    });
  } catch (error) {
    if (error instanceof DamagedRecordError) throw new ApiError(422, error.message, { line: error.line });
    throw error;
  }
  return { events, notice, summary: summarise(path, events, notice ? 1 : 0) };
}
