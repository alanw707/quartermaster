import { emptyTrash } from "./empty-trash.ts";
import { trashRecovery } from "./restore-trash.ts";
import { worktreeUsage } from "./worktree-usage.ts";
import { trashPreview } from "./trash-preview.ts";
import { DamagedRecordError } from "../record.ts";
import { outputProfile } from "../output-profile.ts";
import { contextReport } from "../context-report.ts";
import { contextSavings } from "../context/savings.ts";
import { inspectRequest, requestOverview, partText, rawRequest, toolResultCosts } from "../inspect.ts";
import { project } from "../session-index.ts";
import { cachedHistory, indexedSession, readSession } from "../sessions.ts";

export type DetailMode = "raw" | "inspect" | "overview" | "part";

export function requestDetail(events: import("../record.ts").SessionEvent[], n: number, mode: DetailMode, position?: number) {
  if (mode === "raw") return rawRequest(events, n);
  if (mode === "part") return partText(events, n, position!);
  return mode === "overview" ? requestOverview(events, n) : inspectRequest(events, n);
}

export const reportModes = ["savings", "tool-costs", "output-profile"] as const;
export type ReportMode = typeof reportModes[number];

export type HistoryWork = { mode: "index"; paths: string[] } |
  { mode: "empty-trash"; home: string; revision?: string } |
  { mode: "trash-recovery"; home: string; id: string; revision?: string } |
  { mode: "worktree-usage"; home: string } |
  { mode: "trash-preview"; home: string; ids: string[] } |
  { mode: "history" | "summary" | "request-list" | DetailMode | ReportMode | "context"; path: string; revision: string; number?: number; position?: number };

export function executeHistory(work: HistoryWork) {
  if (work.mode === "empty-trash") return emptyTrash(work.home, work.revision);
  if (work.mode === "trash-recovery") return trashRecovery(work.home, work.id, work.revision);
  if (work.mode === "worktree-usage") return worktreeUsage(work.home);
  if (work.mode === "trash-preview") return trashPreview(work.home, work.ids);
  if (work.mode === "index") {
    for (const path of work.paths) {
      try { indexedSession(path); } catch { /* the caller rechecks the directory for concurrent deletions */ }
    }
    return true;
  }
  const { path, revision, mode } = work;
  const { index, summary } = indexedSession(path);
  if (mode === "output-profile") {
    // This view is not pinned to a particular request. Use the latest index when
    // dequeued. If the file grows during projection, take one snapshot on this
    // worker rather than waiting for a live session to become idle.
    try {
      return project(path, index, "request-list", outputProfile) ?? outputProfile(readSession(path).events);
    } catch (error) {
      if (error instanceof DamagedRecordError) return { damagedLine: error.line };
      throw error;
    }
  }
  if (mode === "savings" && work.number === undefined) {
    // Session totals aren't pinned to a request. Retry a racing projection once,
    // then count outside project so appends during tokenization don't discard
    // a validated snapshot. Keep raw request bodies out of both reads.
    const snapshot = (source: typeof index) => project(path, source, { savings: undefined }, events => events);
    const events = snapshot(index) ?? snapshot(indexedSession(path).index);
    return events && contextSavings(events, path.replace(/\.jsonl$/, ".outputs"));
  }
  if (index.revision !== revision) return;
  if (!index.strict) return;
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
  return project(path, index, { request: n }, events => requestDetail(events, n, mode, work.position));
}
