import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { qmHome, sessionsDir } from "../paths.ts";
import { replaceFile, withFileLock } from "../file-update.ts";
import { sha256 } from "../requests.ts";
import { ApiError, json, type Router } from "./router.ts";

/** Explicit, private text snapshots. Not session messages, not part of history or a Handoff. */
function file(id: string) {
  if (id === "home") return join(qmHome(), "home-draft.txt");
  if (!/^\d{8}-\d{6}-[a-z0-9]+$/i.test(id) || !existsSync(join(sessionsDir(), id + ".jsonl"))) {
    throw new ApiError(404, "Session unavailable.");
  }
  // Session deletion moves the saved draft to Trash with its record.
  return join(sessionsDir(), id + ".draft.txt");
}
function snapshot(path: string) {
  const text = existsSync(path) ? readFileSync(path, "utf8") : "";
  return { text, revision: sha256(text) };
}
export function addDraftRoutes(router: Router) {
  router.get("/api/drafts/:id", ({params}) => json(snapshot(file(params.id!))));
  router.post("/api/drafts/:id", async ({request, params}) => {
    const input = await request.json() as {text?:unknown;revision?:unknown};
    if (typeof input?.text !== "string" || input.text.length > 100000) throw new ApiError(400, "Drafts can contain up to 100,000 characters.");
    const path = file(params.id!);
    const text = input.text;
    return withFileLock(path, () => {
      // Check the session again in case deletion won the lock.
      file(params.id!);
      if (snapshot(path).revision !== input.revision) throw new ApiError(409, "Saved draft changed. Reopen Saved draft to check before replacing it.");
      if (!text) rmSync(path, { force: true });
      else replaceFile(path, text);
      return json(snapshot(path));
    });
  });
}
