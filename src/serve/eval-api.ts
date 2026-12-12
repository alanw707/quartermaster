import { join } from "node:path";
import { compareRuns, CompareError, listRuns, loadRun } from "../eval/compare.ts";
import { runsDirDefault } from "../eval/run.ts";
import { ApiError, json, type Router } from "./router.ts";

/**
 * Evaluation runs (milestone nine, ticket 08), shown under Suggestions:
 *
 *   GET /api/eval/runs                         the runs in QM_HOME's evals/runs, newest first:
 *                                              { dir, runs: [{ id, label?, suite, provider, model, startedAt,
 *                                              endedAt?, tasks, trials, outcomes, path }], skipped }
 *   GET /api/eval/runs/:id                     one run's run.json, whole, and its path
 *   GET /api/eval/compare?baseline=&candidate=[&any=1]
 *                                              the comparison's Markdown ({ markdown }), each trial
 *                                              linked to "#session/<id>", which the app opens (the
 *                                              run.json paths shown unlinked); 400 for
 *                                              runs of different suites without `any`
 *
 * Runs are named by id only: nothing outside the runs folder is read. Read, never written.
 */

const ID = /^(?!\.+$)[\w.-]+$/;

function byId(id: string | null, what: string) {
  if (!id || !ID.test(id)) throw new ApiError(400, `name the ${what ? `${what} ` : ""}run by its id`);
  try {
    return loadRun(join(runsDirDefault(), id), runsDirDefault());
  } catch (error) {
    if (error instanceof CompareError) throw new ApiError(404, error.message);
    throw error;
  }
}

export function addEvalRoutes(router: Router): void {
  router.get("/api/eval/runs", () => json({ dir: runsDirDefault(), ...listRuns(runsDirDefault()) }));
  router.get("/api/eval/runs/:id", ({ params }) => {
    const { run, path } = byId(params.id ?? null, "");
    return json({ run, path });
  });
  router.get("/api/eval/compare", ({ url }) => {
    const baseline = byId(url.searchParams.get("baseline"), "baseline");
    const candidate = byId(url.searchParams.get("candidate"), "candidate");
    try {
      const markdown = compareRuns(baseline, candidate, {
        any: url.searchParams.get("any") === "1",
        link: (trial) => (trial.sessionId ? `#session/${trial.sessionId}` : undefined),
        // The page cannot open a file: the run.json's path is shown, not linked.
        linkFile: () => undefined,
      });
      return json({ markdown });
    } catch (error) {
      if (error instanceof CompareError) throw new ApiError(400, error.message);
      throw error;
    }
  });
}
