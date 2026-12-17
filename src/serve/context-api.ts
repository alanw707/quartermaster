import { contextReport } from "../context-report.ts";
import type { LiveSessions } from "./live-sessions.ts";
import { json, type Router } from "./router.ts";
import { recordRevision } from "../sessions.ts";
import { findRecord } from "../reprint.ts";
import { historyRead } from "./history.ts";
import { openRecord } from "./sessions-api.ts";

/**
 * The Context Usage Report:
 *
 *   GET /api/sessions/:id/context   how the session's context was filled (see context-report.ts)
 *   Prefer: return=minimal requests only the latest verified split.
 */
export function addContextRoutes(router: Router, live?: LiveSessions): void {
  router.get("/api/sessions/:id/context", async ({ params, request }) => {
    const contextMode = request.headers.get("Prefer") === "return=minimal" ? "latest" : "full";
    const summary = await openRecord(params.id!, live, "summary");
    const path = findRecord(summary.session.id);
    const report = await historyRead({ path, revision: recordRevision(path), mode: "context", contextMode });
    if (report && typeof report === "object" && "turns" in report) return json({ session: summary.session, ...report });
    const record = await openRecord(params.id!, live);
    return json({
      session: record.session,
      ...(record.notice ? { notice: record.notice } : {}),
      ...contextReport(record.events, undefined, contextMode),
    });
  });
}
