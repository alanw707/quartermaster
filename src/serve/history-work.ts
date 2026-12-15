import { contextReport } from "../context-report.ts";
import { contextSavings } from "../context/savings.ts";
import { inspectRequest, partText, rawRequest, toolResultCosts } from "../inspect.ts";
import { project } from "../session-index.ts";
import { cachedHistory, indexedSession } from "../sessions.ts";

export type HistoryWork = { mode: "index"; paths: string[] } |
  { mode: "history" | "summary" | "request-list" | "inspect" | "overview" | "part" | "raw" | "savings" | "tool-costs" | "context"; path: string; revision: string; number?: number; position?: number };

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
  if (mode === "context") {
    const latest = index.spans.findLast(span => span.header)?.header?.index;
    return project(path, index, { request: Number(latest) }, events => contextReport(events));
  }
  const n = work.number!;
  if (mode === "savings" || mode === "tool-costs") {
    return project(path, index, { savings: work.number }, events => mode === "tool-costs"
      ? toolResultCosts(events) : contextSavings(events, path.replace(/\.jsonl$/, ".outputs"), work.number));
  }
  return project(path, index, { request: n }, events => {
    if (mode === "raw") return rawRequest(events, n);
    if (mode === "part") return partText(events, n, work.position!);
    const data = inspectRequest(events, n);
    if (mode === "overview" && data?.verified) for (const p of data.parts) p.text = "";
    return data;
  });
}
