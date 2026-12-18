import { join } from "node:path";
import { createHash } from "node:crypto";
import { FileOutputStore, outputsDir } from "../context/output-store.ts";
import { verdictView, type VerdictView } from "../checks/view.ts";
import type { LiveSessions } from "./live-sessions.ts";
import { ApiError, json, type Router } from "./router.ts";
import { openRecord } from "./sessions-api.ts";

/**
 * The verdict in the app (milestone nine, ticket 05): the footer's Verification line, the
 * drawer's Checks tab and the "Not verified" mark read it here.
 *
 *   GET /api/sessions/:id/verdict                 the verdict on the session's record (`VerdictView`):
 *                                                 each check's outcome, latest run and baseline, verified
 *                                                 or why not, and the verdict at the end of each turn that
 *                                                 changed files. A session running here is judged on its
 *                                                 own checks and its folder's HEAD now; an ended one on the
 *                                                 checks its start recorded and the last HEAD it knew.
 *   GET /api/sessions/:id/check-output/:ref       a check's whole output, from the session's Output Store
 *                                                 → { output }; 404 when it is not there.
 */
export function addCheckRoutes(router: Router, live: LiveSessions): void {
  router.get("/api/sessions/:id/verdict", async ({ params }) => {
    // A session running here is judged from its ledger: its record, which may be tens of megabytes, is not read.
    const running = live.get(params.id!);
    if (running) return json(running.verdictView() satisfies VerdictView);
    const record = await openRecord(params.id!, live, "history");
    return json(verdictView(record.events) satisfies VerdictView);
  });

  router.get("/api/sessions/:id/screenshot/:ref", async ({ params }) => {
    const ref = params.ref!;
    if (!/^[0-9a-f]{64}$/.test(ref)) throw new ApiError(404, "No such image");
    const {session} = await openRecord(params.id!, live, "meta");
    const file = Bun.file(join(outputsDir(session.id), ref + ".png"));
    if (!(await file.exists())) throw new ApiError(404, "Screenshot unavailable");
    const bytes = await file.bytes();
    if (createHash("sha256").update(bytes).digest("hex") !== ref) throw new ApiError(409, "Screenshot content changed");
    return json({png: Buffer.from(bytes).toString("base64")});
  });

  router.get("/api/sessions/:id/check-output/:ref", async ({ params }) => {
    const record = await openRecord(params.id!, live, "meta");
    const ref = params.ref!;
    if (!/^[0-9a-f]{64}$/.test(ref)) throw new ApiError(404, "no such output");
    const output = new FileOutputStore(outputsDir(record.session.id)).get(ref);
    if (output === undefined) throw new ApiError(404, "This output is not kept: the session's outputs folder does not have it.");
    return json({ output });
  });
}
