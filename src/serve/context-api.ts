import { contextReport } from "../context-report.ts";
import type { LiveSessions } from "./live-sessions.ts";
import { json, type Router } from "./router.ts";
import { openRecord } from "./sessions-api.ts";

/**
 * The Context Usage Report:
 *
 *   GET /api/sessions/:id/context   how the session's context was filled (see context-report.ts)
 */
export function addContextRoutes(router: Router, live?: LiveSessions): void {
  router.get("/api/sessions/:id/context", async ({ params }) => {
    const record = await openRecord(params.id!, live);
    return json({
      session: record.session,
      ...(record.notice ? { notice: record.notice } : {}),
      ...contextReport(record.events),
    });
  });
}
