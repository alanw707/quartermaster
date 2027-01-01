import { workerOutcome } from "../workers/list-facts.ts";
import { indexedSession, recordPaths } from "../session-history.ts";
import { groupCosts, respondedTo, type Cost, type Tokens } from "../cost.ts";
import { selectionRevision } from "./storage-evidence.ts";
import { qmHome } from "../paths.ts";
import { chainReport } from "../chain.ts";
import { treeReport } from "../workers/tree-cost.ts";
import { trashGroup, type TrashTarget } from "../workers/trash.ts";
import { CannotDelete, checkDeletion, checkTrashDestination, deleteSession } from "../delete.ts";
import { exchange } from "../exchange.ts";
import { DamagedRecordError, type SessionEvent } from "../record.ts";
import { findRecord, ReprintError } from "../reprint.ts";
import { historyRead, prepareLibrary } from "./history.ts";
import { recordRevision, costReport, indexedSummary, listEntry, readSessionAsync, sessionList, type ReadSession, type SessionListEntry } from "../sessions.ts";
import { runningIn } from "../running-mark.ts";
import { liveStatus, type LiveSessions, type LiveStatus } from "./live-sessions.ts";
import { ApiError, json, type Router } from "./router.ts";
import { recordedWorktree, type SessionWorktree } from "../workspace.ts";

/**
 * Past sessions:
 *
 *   GET /api/sessions             the session list, as `qm sessions`
 *   GET /api/sessions/:id         one session and its exchange
 *   GET /api/sessions/:id/cost    its per-turn cost table, as `qm cost`
 *   GET /api/sessions/:id/chain   its Session Chain costed, as `qm cost --chain`
 *   GET /api/sessions/:id/tree    its Session Tree (its chief and every worker) costed, as `qm cost --tree`
 *   DELETE /api/sessions/:id      move its record to the trash, as `qm sessions delete` (delete.ts): 200 { id, trashedTo };
 *                                 404 no such session; 409 running, here or in another process ({ error, reason })
 *
 * `:id` is a session id or a prefix that fits only one session. A session
 * this core is running has `status: "running"` (its record has no end yet)
 * and `live: { status: "running" | "waiting", busy }` (`ServedListEntry`).
 * The list's changes stream from `GET /api/sessions/events` (session-events-api.ts).
 */
export function addSessionRoutes(router: Router, live?: LiveSessions): void {
  router.get("/api/command-center/agents", async () => {
    const report = await historyRead({ mode: "agent-report" });
    if (!report) throw new ApiError(503, "Could not read agent usage.");
    return json(report);
  });

  // No transcript reads or repository probes. Count each recorded turn once,
  // including workers whose costs also appear in their chief's tree totals.
  router.get("/api/command-center", async () => {
    await prepareLibrary();
    const since = new Date().setHours(0, 0, 0, 0);
    let tokens = 0, partial = false, unpriced = 0;
    const costs: Cost[] = [];
    const stopped: string[] = [];
    const transitions: Record<string, { time: number; event: string }[]> = Object.create(null);
    const actions: Record<string, string> = Object.create(null);
    for (const path of recordPaths()) {
      try {
        const { index, summary } = indexedSession(path);
        if (index.unreadableLines) partial = true;
        if (summary.brief && workerOutcome(index.facts.findLast(e => e.type === "worker_report"), summary.endReason) === "stopped")
          stopped.push(summary.id);
        const worker = summary.brief && live?.get(summary.brief.chief)?.workers.find(w => w.workerId === summary.id);
        if (worker?.activity?.action) actions[summary.id] = worker.activity.action;
        const history: { time: number; event: string }[] = [];
        let previous = 0, cursor = 0, failed = false;
        for (const event of index.facts) {
          if (event.type === "assistant_message") failed = event.failed === true;
          if (event.type !== "turn_usage" || !(Date.parse(event.time) >= since)) continue;
          const time = Date.parse(event.time);
          // A new turn starts at its first request. Retries and tool calls
          // within that turn do not produce additional feed rows.
          if (previous) {
            while (cursor < index.spans.length && (index.spans[cursor]!.header?.seq ?? 0) <= previous) cursor++;
            const request = index.spans[cursor]?.header;
            if (request && request.seq < event.seq) history.push({ time: Date.parse(request.time), event: "Working" });
          }
          history.push({ time, event: failed ? "Stuck" : "Done" });
          previous = event.seq;
          failed = false;
          if (respondedTo({ requests: Number(event.requests) })) {
            const cost = event.cost as Cost | undefined;
            if (cost && Number.isFinite(cost.amount) && typeof cost.provider === "string" && typeof cost.unit === "string") costs.push(cost);
            else unpriced++;
          }
          const usage = event.tokens as Tokens | undefined;
          if (!usage) { partial = true; continue; }
          for (const value of [usage.input, usage.output, usage.cacheRead, usage.cacheWrite]) {
            if (Number.isFinite(value) && value >= 0) tokens += value;
            else partial = true;
          }
        }
        if (history.length) transitions[summary.id] = history.slice(-30);
      } catch { partial = true; }
    }
    return json({ tokens, partial, costs: groupCosts(costs), unpriced, actions, stopped, transitions });
  });

  router.get("/api/sessions", async () => {
    await prepareLibrary();
    const list = sessionList();
    return json({ ...list, sessions: list.sessions.map((entry) => withStatus(entry, live)) });
  });

  router.get("/api/sessions/:id", async ({ params }) => {
    const record = await openRecord(params.id!, live, "history");
    const pendingHandoff = live?.get(record.session.id)?.pendingHandoff;
    return json({
      session: record.session,
      ...(record.session.brief ? { activity: live?.get(record.session.brief.chief)?.workers.find(w => w.workerId === record.session.id)?.activity } : {}),
      start: startFacts(record.events),
      ...(record.notice ? { notice: record.notice } : {}),
      ...(pendingHandoff ? { pendingHandoff } : {}),
      exchange: exchange(record.events),
    });
  });

  router.get("/api/sessions/:id/cost", async ({ params }) => {
    const record = await openRecord(params.id!, live, "meta");
    const report = costReport(record.summary);
    // The page says itself that a session is running or was interrupted.
    const notes = report.notes.filter((note) => !note.includes("no session_end"));
    return json({ ...report, notes, session: record.session });
  });

  router.get("/api/sessions/:id/chain", async ({ params }) => {
    // Opened strictly first, so a missing or damaged record answers as the other views do.
    const record = await openRecord(params.id!, live, "meta");
    const chain = chainReport(record.session.id);
    return json({ ...chain, sessions: chain.sessions.map((s) => ({ ...s, session: withStatus(s.session, live) })) });
  });

  router.get("/api/sessions/:id/tree", async ({ params }) => {
    const record = await openRecord(params.id!, live, "meta");
    const tree = treeReport(record.session.id);
    return json({ ...tree, sessions: tree.sessions.map((s) => ({ ...s, session: withStatus(s.session, live) })) });
  });

  router.post("/api/session-trash/preview", async ({ request }) => {
    const ids = (await request.json().catch(() => null) as { ids?: unknown } | null)?.ids;
    if (!Array.isArray(ids) || !ids.length || !ids.every(id => typeof id === "string" && /^[a-z0-9_-]+$/i.test(id))) {
      throw new ApiError(400, "Choose sessions to preview.");
    }
    // A record without session_end is running now or was interrupted: only the latter is reported.
    const running = ids.filter(id => !!(live?.get(id) || live?.workerRunning(id)) || runningIn(id) !== undefined);
    const report = await historyRead({ mode: "trash-preview", home: qmHome(), ids, running });
    if (!report) throw new ApiError(503, "Could not verify storage dependencies.");
    return json(report);
  });

  router.post("/api/session-trash", async ({ request }) => {
    const body = await request.json().catch(() => null) as { target?: TrashTarget; ids?: unknown; stop?: unknown; reviewed?: unknown; revision?: unknown } | null;
    const target = body?.target;
    const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every(id => typeof id === "string");
    if (!body || !target || typeof target !== "object" ||
        !("folder" in target ? typeof target.folder === "string" && target.folder : typeof target.chief === "string" && target.chief) ||
        !strings(body.ids) || !body.ids.length || !strings(body.stop)) {
      throw new ApiError(400, "Choose the sessions to move to Trash.");
    }
    const confirmed = new Set<string>(body.ids);
    const stop = new Set<string>(body.stop);
    const reviewed = body.reviewed === undefined ? confirmed : new Set(strings(body.reviewed) ? body.reviewed : []);
    const chiefOnly = body.reviewed !== undefined;
    if (chiefOnly && (!("chief" in target) || "folder" in target || confirmed.size !== 1 || !confirmed.has(target.chief) || !reviewed.has(target.chief))) {
      throw new ApiError(400, "Only a Chief can be moved without its workers.");
    }
    const active = (id: string) => !!(live?.get(id) || live?.workerRunning(id));
    const review = () => {
      const group = trashGroup(sessionList().sessions, target);
      if (group.length !== reviewed.size || group.some(e => !reviewed.has(e.id))) {
        throw new ApiError(409, "The session list changed. Review the selection again.");
      }
      return chiefOnly ? group.filter(e => confirmed.has(e.id)) : group;
    };
    await prepareLibrary();
    let moved = 0;
    try {
      const group = review();
      if (body.revision !== undefined && body.revision !== selectionRevision(qmHome(), [...confirmed])) {
        throw new ApiError(409, "Stored evidence changed. Cancel and preview storage again before moving sessions.");
      }
      // Check the entire selection before stopping any live Chiefs. Never resolve a missing ID as a prefix.
      for (const { id } of group) {
        if (active(id)) {
          if (!stop.has(id)) throw new ApiError(409, "A session started running. Review the selection again.");
          checkTrashDestination(id);
        } else checkDeletion(id, { exact: true });
      }
      for (const { id } of group) {
        const session = live?.get(id);
        if (session && stop.has(id)) await session.end("user_exit");
      }
      const final = review();
      for (const { id } of final) checkDeletion(id, { isRunning: active, exact: true });
      for (const { id } of final) {
        const deleted = deleteSession(id, { isRunning: active, deferCollection: true, exact: true });
        moved++;
        live?.deleted(deleted.id);
      }
      return json({ moved });
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (error instanceof CannotDelete && !moved) {
        if (error.reason === "collision") throw new ApiError(409, error.message);
        throw new ApiError(409, error.reason === "running" ? "A session is still running. Stop it before trying again." : "A session is no longer available.");
      }
      throw new ApiError(409, `Moved ${moved} of ${confirmed.size} sessions to Trash. Check the remaining sessions and try again.`);
    }
  });

  router.delete("/api/sessions/:id",({ params }) => {
    let deleted;
    try {
      deleted = deleteSession(params.id!, { isRunning: (id) => live?.get(id) !== undefined });
    } catch (error) {
      if (!(error instanceof CannotDelete)) throw error;
      throw new ApiError(error.reason === "unknown" ? 404 : 409, error.message, { reason: error.reason });
    }
    // Every open page's list drops it (session-events-api.ts).
    live?.deleted(deleted.id);
    return json(deleted);
  });
}

/**
 * What the session's header shows from its `session_start`: the permission
 * level (yolo said so, story 22) and the project files that applied
 * (story 13), and the extensions it loaded (milestone five, ticket 01).
 * `permissionLevel` is null for a record without one. `worktree`: the worktree
 * made for the session to work in, with its branch (milestone eight, ticket 07). `shellUntracked`: the
 * folder is not in a git repository (its last `workspace` event has no `git`), so shell changes are not
 * tracked (ticket 02); absent in git, and for a record written before milestone eight.
 */
export type StartFacts = { lead?: true; fromChat?: string; chatOnly?: true; permissionLevel: string | null; projectFiles: string[]; extensions: { name: string; layer: string }[]; worktree?: SessionWorktree; shellUntracked?: true };

export type SessionDetail = { pendingHandoff?: import("./live-sessions.ts").PendingHandoff; session: ServedListEntry; start: StartFacts; notice?: string; exchange: ReturnType<typeof exchange> };

export function startFacts(events: readonly SessionEvent[]): StartFacts {
  const start = events.find((e) => e.type === "session_start");
  const source = events.find(e => e.type === "chat_link")?.source;
  const level = start?.permissionLevel;
  const files = start?.projectFiles;
  const worktree = recordedWorktree(events);
  const workspace = events.findLast((e) => e.type === "workspace");
  return {
    ...(typeof source === "string" && /^[a-z0-9-]+$/i.test(source) && source !== start?.sessionId ? { fromChat: source } : {}),
    ...(start?.bot === "quartermaster" ? { lead: true as const } : {}),
    ...(start?.chatOnly === true ? { chatOnly: true as const } : {}),
    permissionLevel: typeof level === "string" ? level : null,
    projectFiles: Array.isArray(files) ? files.filter((f): f is string => typeof f === "string") : [],
    extensions: Array.isArray(start?.extensions)
      ? (start.extensions as unknown[])
          .filter((e): e is { name: string; layer: string } => typeof (e as any)?.name === "string" && typeof (e as any)?.layer === "string")
          .map(({ name, layer }) => ({ name, layer }))
      : [],
    ...(worktree ? { worktree } : {}),
    ...(workspace && workspace.git === undefined ? { shellUntracked: true as const } : {}),
  };
}

/**
 * A list entry as this core sees it: `running` when this core is running the
 * session (its record has no end yet), with `live`, where it stands
 * (`LiveStatus`: running or waiting for permission, and whether a turn runs).
 */
export type ServedListEntry = SessionListEntry & { lead?: true; live?: LiveStatus; external?: true };

export function withStatus(entry: SessionListEntry, live: LiveSessions | undefined): ServedListEntry {
  const running = live?.get(entry.id);
  if (running) return { ...entry, ...(running.lead ? { lead: true as const } : {}), status: "running", statusText: "running", live: liveStatus(running) };
  // A worker of a chief this core runs, while its `delegate` call runs (milestone ten, ticket 07).
  if (live?.workerRunning(entry.id)) return { ...entry, status: "running", statusText: "running", live: { status: "running", busy: true } };
  if (entry.status === "interrupted" && !entry.recoverable) return { ...entry, external: true };
  return entry;
}

/** A session's record, with its summary as every per-session view reports it. */
export type OpenedRecord = ReadSession & { session: SessionListEntry };

/**
 * A session's record by id, read strictly (`readSession`): an incomplete
 * last line is left out with a notice; any other unreadable line is a
 * damaged record, answered with 422 and the line, and nothing from the
 * record is shown. `session` is the one summary every per-session view
 * returns, `running` when `live` is running the session. `mode` says how much
 * is read: "meta" the session alone, from the index when it is current (no
 * events); "summary" its summary; "history" its events without request bodies
 * and blocks, off the event loop for a large record; "full" every event.
 */
export async function openRecord(id: string, live?: LiveSessions, mode: "meta" | "history" | "summary" | "full" = "full"): Promise<OpenedRecord> {
  // A session id is letters, digits and dashes; anything else (a path) is no session.
  if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new ApiError(404, `no session "${id}"`);
  let path: string;
  try {
    path = findRecord(id);
  } catch (error) {
    if (error instanceof ReprintError) throw new ApiError(404, error.message);
    throw error;
  }
  try {
    const revision = recordRevision(path);
    // The session alone (its id, folder, status): from the index without reading an event, else as "summary".
    if (mode === "meta") {
      const summary = indexedSummary(path, revision);
      if (summary) return { events: [], summary, session: withStatus(listEntry(summary), live) };
    }
    const read = mode === "meta" ? "summary" : mode;
    const history = read === "full" ? undefined : await historyRead({ path, revision, mode: read }) as ReadSession | undefined;
    const record = history ?? await sharedRead(path, revision);
    return { ...record, session: withStatus(listEntry(record.summary), live) };
  } catch (error) {
    if (error instanceof DamagedRecordError) throw new ApiError(422, error.message, { line: error.line });
    throw error;
  }
}

// The archive opens exchange, cost, chain, handoff and checks together.
// Share concurrent reads of the same revision only. Release the events
// immediately after parsing so history never becomes a permanent cache.
const opening = new Map<string, Promise<ReadSession>>();
function sharedRead(path: string, revision: string): Promise<ReadSession> {
  const key = path + ":" + revision;
  const pending = opening.get(key);
  if (pending) return pending;
  const read = readSessionAsync(path).finally(() => opening.delete(key));
  opening.set(key, read);
  return read;
}
