import { contextReport } from "../context-report.ts";
import { listEntry } from "../sessions.ts";
import { json, type Router } from "./router.ts";
import { openRecord } from "./sessions-api.ts";

/**
 * The Context Usage Report:
 *
 *   GET /api/sessions/:id/context   how the session's context was filled (see context-report.ts)
 */
export function addContextRoutes(router: Router): void {
  router.get("/api/sessions/:id/context", ({ params }) => {
    const record = openRecord(params.id!);
    return json({
      session: listEntry(record.summary),
      ...(record.notice ? { notice: record.notice } : {}),
      ...contextReport(record.events),
    });
  });
}
