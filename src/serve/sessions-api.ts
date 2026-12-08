import { exchange } from "../exchange.ts";
import { DamagedRecordError } from "../record.ts";
import { findRecord, ReprintError } from "../reprint.ts";
import { costReport, listEntry, readSession, sessionList, type ReadSession, type SessionListEntry } from "../sessions.ts";
import type { LiveSessions } from "./live-sessions.ts";
import { ApiError, json, type Router } from "./router.ts";

/**
 * Past sessions:
 *
 *   GET /api/sessions             the session list, as `qm sessions`
 *   GET /api/sessions/:id         one session and its exchange
 *   GET /api/sessions/:id/cost    its per-turn cost table, as `qm cost`
 *
 * `:id` is a session id or a prefix that fits only one session. A session
 * this core is running has `status: "running"` (its record has no end yet).
 */
export function addSessionRoutes(router: Router, live?: LiveSessions): void {
  const withStatus = (entry: SessionListEntry): SessionListEntry => (live?.get(entry.id) ? { ...entry, status: "running" } : entry);

  router.get("/api/sessions", () => {
    const list = sessionList();
    return json({ ...list, sessions: list.sessions.map(withStatus) });
  });

  router.get("/api/sessions/:id", ({ params }) => {
    const record = openRecord(params.id!);
    return json({
      session: withStatus(listEntry(record.summary)),
      ...(record.notice ? { notice: record.notice } : {}),
      exchange: exchange(record.events),
    });
  });

  router.get("/api/sessions/:id/cost", ({ params }) => {
    const record = openRecord(params.id!);
    return json(costReport(record.summary));
  });
}

/**
 * A session's record by id, read strictly (`readSession`): an incomplete
 * last line is left out with a notice; any other unreadable line is a
 * damaged record, answered with 422 and the line, and nothing from the
 * record is shown.
 */
export function openRecord(id: string): ReadSession {
  // A session id is letters, digits and dashes; anything else (a path) is no session.
  if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new ApiError(404, `no session "${id}"`);
  let path: string;
  try {
    path = findRecord(id);
  } catch (error) {
    if (error instanceof ReprintError) throw new ApiError(404, error.message);
    throw error;
  }
  try {
    return readSession(path);
  } catch (error) {
    if (error instanceof DamagedRecordError) throw new ApiError(422, error.message, { line: error.line });
    throw error;
  }
}