import { chainReport } from "../chain.ts";
import { treeReport } from "../workers/tree-cost.ts";
import { CannotDelete, deleteSession } from "../delete.ts";
import { exchange } from "../exchange.ts";
import { DamagedRecordError, type SessionEvent } from "../record.ts";
import { findRecord, ReprintError } from "../reprint.ts";
import { historyRead, prepareLibrary } from "./history.ts";
import { recordRevision, costReport, listEntry, readSessionAsync, sessionList, type ReadSession, type SessionListEntry } from "../sessions.ts";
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
    const record = await openRecord(params.id!, live, "summary");
    const report = costReport(record.summary);
    // A session still running has no session_end yet, and that is no news.
    const notes = record.session.status === "running" ? report.notes.filter((note) => !note.includes("no session_end")) : report.notes;
    return json({ ...report, notes, session: record.session });
  });

  router.get("/api/sessions/:id/chain", async ({ params }) => {
    // Opened strictly first, so a missing or damaged record answers as the other views do.
    const record = await openRecord(params.id!, live, "summary");
    const chain = chainReport(record.session.id);
    return json({ ...chain, sessions: chain.sessions.map((s) => ({ ...s, session: withStatus(s.session, live) })) });
  });

  router.get("/api/sessions/:id/tree", async ({ params }) => {
    const record = await openRecord(params.id!, live, "summary");
    const tree = treeReport(record.session.id);
    return json({ ...tree, sessions: tree.sessions.map((s) => ({ ...s, session: withStatus(s.session, live) })) });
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
export type StartFacts = { permissionLevel: string | null; projectFiles: string[]; extensions: { name: string; layer: string }[]; worktree?: SessionWorktree; shellUntracked?: true };

export type SessionDetail = { pendingHandoff?: import("./live-sessions.ts").PendingHandoff; session: ServedListEntry; start: StartFacts; notice?: string; exchange: ReturnType<typeof exchange> };

export function startFacts(events: readonly SessionEvent[]): StartFacts {
  const start = events.find((e) => e.type === "session_start");
  const level = start?.permissionLevel;
  const files = start?.projectFiles;
  const worktree = recordedWorktree(events);
  const workspace = events.findLast((e) => e.type === "workspace");
  return {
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
export type ServedListEntry = SessionListEntry & { live?: LiveStatus };

export function withStatus(entry: SessionListEntry, live: LiveSessions | undefined): ServedListEntry {
  const running = live?.get(entry.id);
  if (running) return { ...entry, status: "running", statusText: "running", live: liveStatus(running) };
  // A worker of a chief this core runs, while its `delegate` call runs (milestone ten, ticket 07).
  if (live?.workerRunning(entry.id)) return { ...entry, status: "running", statusText: "running", live: { status: "running", busy: true } };
  return entry;
}

/** A session's record, with its summary as every per-session view reports it. */
export type OpenedRecord = ReadSession & { session: SessionListEntry };

/**
 * A session's record by id, read strictly (`readSession`): an incomplete
 * last line is left out with a notice; any other unreadable line is a
 * damaged record, answered with 422 and the line, and nothing from the
 * record is shown. `session` is the one summary every per-session view
 * returns, `running` when `live` is running the session.
 */
export async function openRecord(id: string, live?: LiveSessions, mode: "history" | "summary" | "request-list" | "full" = "full"): Promise<OpenedRecord> {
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
    const history = mode === "full" ? undefined : await historyRead({ path, revision, mode }) as ReadSession | undefined;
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
