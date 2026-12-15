import { contextLimitOf } from "../context-report.ts";
import { requestDetail, type DetailMode, type ReportMode } from "./history-work.ts";
import { allRequests, rawRequest, toolResultCosts, turnHeads } from "../inspect.ts";
import { ApiError, json, type Router } from "./router.ts";
import { openRecord } from "./sessions-api.ts";
import { findRecord } from "../reprint.ts";
import { recordRevision } from "../sessions.ts";
import { historyRead } from "./history.ts";

async function detail(id: string, n: number, mode: DetailMode, position?: number) {
  if (/^[A-Za-z0-9_-]+$/.test(id)) {
    try {
      const path = findRecord(id);
      const result = await historyRead({ path, revision: recordRevision(path), mode, number: n, position });
      if (result) return result;
    } catch { /* use normal API errors below */ }
  }
  const record = await openRecord(id);
  return requestDetail(record.events, n, mode, position);
}

/**
 * The Inspector:
 *
 *   GET /api/sessions/:id/requests          every request the session sent (failed
 *                                           ones and retries too), each turn's
 *                                           opening message, and the context limit;
 *                                           a request whose response reported no
 *                                           usage has `tokens: null`
 *   GET /api/sessions/:id/requests/:n       request n taken apart (see inspect.ts)
 *   GET /api/sessions/:id/requests/:n/raw   its bytes as sent, verified; the
 *                                           statement in `x-qm-verification`, and
 *                                           the rebuild check's (ADR-0013) in
 *                                           `x-qm-rebuild-check`, as `qm request`
 *                                           prints them. 422 when verification fails.
 *   GET /api/sessions/:id/tool-results      each tool result's Tool Result Cost, by
 *                                           tool, the costliest first (toolResultCosts);
 *                                           token figures are estimates
 */
export function addInspectorRoutes(router: Router): void {
  router.get("/api/sessions/:id/output-profile", async ({ params }) => {
    const data = await report(params.id!, "output-profile");
    if (!data) throw new ApiError(503, "Output profile unavailable for this record");
    if (typeof data === "object" && "damagedLine" in data) {
      throw new ApiError(422, "Damaged session record at line " + data.damagedLine, { line: data.damagedLine });
    }
    return json(data);
  });

  router.get("/api/sessions/:id/requests", async ({ params }) => {
    const record = await openRecord(params.id!, undefined, "request-list");
    return json({ requests: allRequests(record.events), turns: turnHeads(record.events), limit: contextLimitOf(record.events) });
  });

  async function report(id: string, mode: ReportMode, number?: number) {
    if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new ApiError(404, "Unknown session");
    let path: string;
    try { path = findRecord(id); } catch { throw new ApiError(404, "Unknown session"); }
    return historyRead({ path, revision: recordRevision(path), mode, number });
  }
  for (const suffix of ["/savings", "/requests/:n/savings"]) {
    router.get("/api/sessions/:id" + suffix, async ({ params }) => {
      const data = await report(params.id!, "savings", params.n ? requestNumber(params.n) : undefined);
      if (!data) throw new ApiError(503, "Savings unavailable for this record");
      return json(data);
    });
  }
  router.get("/api/sessions/:id/tool-results", async ({ params }) => {
    const data = await report(params.id!, "tool-costs");
    if (data) return json(data);
    const record = await openRecord(params.id!);
    return json(toolResultCosts(record.events));
  });

  router.get("/api/sessions/:id/requests/:n/overview", async ({ params }) => {
    const data = await detail(params.id!, requestNumber(params.n!), "overview");
    if (!data) throw new ApiError(404, "Unknown request");
    return json(data);
  });
  router.get("/api/sessions/:id/requests/:n/parts/:position", async ({ params }) => {
    if (!/^\d+$/.test(params.position!)) throw new ApiError(400, "Invalid part");
    const data = await detail(params.id!, requestNumber(params.n!), "part", Number(params.position));
    if (!data) throw new ApiError(404, "Part unavailable");
    return json(data);
  });
  router.get("/api/sessions/:id/requests/:n", async ({ params }) => {
    const inspection = await detail(params.id!, requestNumber(params.n!), "inspect");
    if (!inspection) throw new ApiError(404, `session ${params.id} sent no request ${params.n}`);
    return json(inspection);
  });

  router.get("/api/sessions/:id/requests/:n/raw", async ({ params }) => {
    const raw = await detail(params.id!, requestNumber(params.n!), "raw") as ReturnType<typeof rawRequest>;
    if (!raw) throw new ApiError(404, `session ${params.id} sent no request ${params.n}`);
    if (!raw.ok) {
      const { ok: _, statement, ...hashes } = raw;
      throw new ApiError(422, statement, { verified: false, ...hashes });
    }
    return new Response(raw.bytes, {
      headers: { "content-type": "application/octet-stream", "x-qm-verification": raw.statement, "x-qm-rebuild-check": raw.rebuildCheck.statement },
    });
  });
}

/** A request number from the path; anything but a whole number from 1 is no request. */
function requestNumber(text: string): number {
  const n = Number(text);
  if (!/^\d+$/.test(text) || n < 1) throw new ApiError(404, `"${text}" is not a request number; requests count from 1`);
  return n;
}
