import { contextLimitOf } from "../context-report.ts";
import { allRequests, inspectRequest, rawRequest, toolResultCosts, turnHeads } from "../inspect.ts";
import { ApiError, json, type Router } from "./router.ts";
import { openRecord } from "./sessions-api.ts";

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
  router.get("/api/sessions/:id/requests", async ({ params }) => {
    const record = await openRecord(params.id!, undefined, "request-list");
    return json({ requests: allRequests(record.events), turns: turnHeads(record.events), limit: contextLimitOf(record.events) });
  });

  router.get("/api/sessions/:id/tool-results", async ({ params }) => {
    const record = await openRecord(params.id!);
    return json(toolResultCosts(record.events));
  });

  router.get("/api/sessions/:id/requests/:n", async ({ params }) => {
    const record = await openRecord(params.id!);
    const inspection = inspectRequest(record.events, requestNumber(params.n!));
    if (!inspection) throw new ApiError(404, `session ${params.id} sent no request ${params.n}`);
    return json(inspection);
  });

  router.get("/api/sessions/:id/requests/:n/raw", async ({ params }) => {
    const record = await openRecord(params.id!);
    const raw = rawRequest(record.events, requestNumber(params.n!));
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
