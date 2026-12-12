import { priceTableProviders } from "../cost.ts";
import { pricedModels, reprice } from "../reprice.ts";
import type { LiveSessions } from "./live-sessions.ts";
import { ApiError, json, type Router } from "./router.ts";
import { openRecord } from "./sessions-api.ts";

/**
 * Repricing:
 *
 *   GET /api/prices                                         the priced models of every provider's table
 *   GET /api/sessions/:id/reprice?provider=..&model=..      a session repriced against that model
 *
 * Nothing is written to the record.
 */
export function addRepriceRoutes(router: Router, live?: LiveSessions): void {
  router.get("/api/prices", () => json({ providers: pricedModels(priceTableProviders()) }));

  router.get("/api/sessions/:id/reprice", async ({ params, url }) => {
    const provider = url.searchParams.get("provider");
    const model = url.searchParams.get("model");
    if (!provider || !model) throw new ApiError(400, "name the provider and model to reprice against (?provider=...&model=...)");
    const record = await openRecord(params.id!, live);
    const result = reprice(record.events, { provider, model });
    if (result.kind === "unpriced") throw new ApiError(422, result.error, { target: result.target });
    // `notice` is the repricing's own; a torn last line of the record is a note.
    return json({
      session: record.session,
      ...result,
      notes: [...(record.notice ? [record.notice] : []), ...result.notes],
    });
  });
}
