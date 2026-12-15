import { inspectRequest, rawRequest } from "../inspect.ts";
import { project } from "../session-index.ts";
import { cachedHistory, indexedSession } from "../sessions.ts";

export type HistoryWork = { mode: "index"; paths: string[] } |
  { mode: "history" | "summary" | "request-list" | "inspect" | "raw"; path: string; revision: string; number?: number };

export function executeHistory(work: HistoryWork) {
  if (work.mode === "index") {
    for (const path of work.paths) {
      try { indexedSession(path); } catch { /* the caller rechecks the directory for concurrent deletions */ }
    }
    return true;
  }
  const { path, revision, mode } = work;
  const { index, summary } = indexedSession(path);
  if (!index.strict || index.revision !== revision) return;
  if (mode === "summary") return { summary, events: [] };
  if (mode === "history" || mode === "request-list") return cachedHistory(path, revision, mode);
  const n = work.number!;
  return project(path, index, { request: n }, events =>
    mode === "raw" ? rawRequest(events, n) : inspectRequest(events, n));
}
