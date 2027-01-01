import { acceptCallId } from "../workers/combined.ts";
import { unavailableReason, type FileChange } from "../checkpoints/change.ts";
import { realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { openCommand } from "./settings-api.ts";
import { randomBytes } from "node:crypto";
import { appendToIdleRecord, RecordBusy, type SessionEvent } from "../record.ts";
import { shellReviews } from "../checkpoints/shell-journal.ts";
import { sessionHasGit, sessionStore } from "../checkpoints/session-store.ts";
import type { CheckpointStore } from "../checkpoints/store.ts";
import {
  applyRestore,
  changesOf,
  planRestore,
  selectPartial,
  readIn,
  type ChangeFilter,
  type ChangeToUndo,
  type FilePlan,
  type Restored,
  type RestoredFile,
  type RestorePlan,
} from "../checkpoints/restore.ts";
import { SessionEnded, TurnRunning, type LiveSessions } from "./live-sessions.ts";
import { ApiError, json, type Router } from "./router.ts";
import { openRecord } from "./sessions-api.ts";
import { findRecord } from "../reprint.ts";

/**
 * The app's Changes tab (milestone eight, ticket 06; ADR-0021), over the same
 * core as `qm changes` and `qm restore`:
 *
 *   GET  /api/sessions/:id/changes        each turn's changed files, with their
 *                                         contents before and after (from the
 *                                         checkpoint store), the restores made,
 *                                         and whether the folder is a git repository
 *   POST /api/sessions/:id/restore/plan   { turn?, file? } → the restore worked out,
 *                                         per file: applied (with the file now and
 *                                         after), conflict (its hunks) or skipped
 *                                         (why); nothing written. Its `planToken`
 *                                         carries it out.
 *   POST /api/sessions/:id/restore        { planToken, partialFiles? } → writes the applied files
 *                                         (each re-checked against its hash), records
 *                                         `restored` in the session, says what happened.
 *                                         409 while the session's turn runs.
 *
 * A plan is kept in memory for half an hour, and used once.
 */

/** One file's changes in one turn: its content before the turn's first change to it, and after its last. */
export type ChangedFile = {
  path: string;
  /** The tools that changed it (`write`, `edit`, `shell`). */
  by: string[];
  toolCallIds: string[];
  beforeUnavailable?: FileChange["beforeUnavailable"];
  /** SHA-256 before and after. A missing original is flagged separately. */
  before: string | null;
  after: string | null;
  stored: boolean;
  /** The contents, for the diff; absent when they cannot be had (`note` says why). */
  beforeText?: string | null;
  afterText?: string | null;
  note?: string;
};

export type ChangedTurn = { turn: number; files: ChangedFile[] };

/** A `restored` event, counted: which turn or file it undid, and how many files each way. */
export type RestoreSummary = { turn?: number; file?: string; applied: number; partial?: number; conflict: number; skipped: number; changed: number };

export type ChangesView = { reviews?: { turn: number; note: string; files: ChangedFile[] }[]; git: boolean; turns: ChangedTurn[]; restores: RestoreSummary[] };

/** One file of a plan as the app shows it: an applied file also has its content now, for the diff. */
export type PlannedFile = (Extract<FilePlan, { result: "applied" }> & { now: string | null }) | Exclude<FilePlan, { result: "applied" }>;

export type PlanView = { planToken: string; turn?: number; file?: string; files: PlannedFile[] };

export type RestoreDone = { turn?: number; file?: string; files: RestoredFile[] };

const PLAN_LIFETIME_MS = 30 * 60 * 1000;
const MAX_PLANS = 50;

type HeldPlan = { sessionId: string; filter: ChangeFilter; toolCallIds: string[]; plan: RestorePlan; made: number };

export function addChangesRoutes(router: Router, live: LiveSessions): void {
  const plans = new Map<string, HeldPlan>();

  router.get("/api/sessions/:id/changes", async ({ params }) => {
    const record = await openRecord(params.id!, live, "history");
    const cwd = cwdOf(record.events);
    return json(changesView(record.events, sessionStore(record.events, cwd)) satisfies ChangesView);
  });

  router.post("/api/sessions/:id/restore/plan", async ({ params, request }) => {
    const record = await openRecord(params.id!, live, "history");
    const body = (await request.json().catch(() => ({}))) as { turn?: unknown; file?: unknown; workerId?: unknown };
    const worker = body?.workerId;
    if (worker !== undefined && (typeof worker !== "string" || !worker || body.turn !== undefined || body.file !== undefined))
      throw new ApiError(400, "Choose one accepted job to undo.");
    const filter = worker === undefined ? filterOf(body) : { toolCallIds: [acceptCallId(worker)] };
    // The provider chooses tool call IDs. An ID match alone cannot identify
    // accepted files. Require a locally recorded worker change as well.
    const accepted = worker === undefined ? undefined : new Set(record.events.filter(event =>
      event.type === "file_changed" && event.by === "worker" && event.worker === worker).map(e => e.seq));
    const changes = changesOf(record.events, filter).filter(change => !accepted || accepted.has(change.seq));
    if (changes.length === 0) throw new ApiError(404, `No file changes in ${scopeOf(filter)}, so nothing to restore.`);
    const cwd = cwdOf(record.events);
    const store = sessionStore(record.events, cwd);
    const read = readIn(cwd);
    const plan = planRestore(changes, read, (sha) => store.get(sha));
    forgetOld(plans);
    const planToken = randomBytes(16).toString("hex");
    plans.set(planToken, {
      sessionId: record.session.id,
      filter,
      toolCallIds: [...new Set(changes.map((change) => change.toolCallId))],
      plan,
      made: Date.now(),
    });
    const files = plan.files.map((file): PlannedFile => {
      if (file.result !== "applied") return file;
      const bytes = read(file.path);
      return { ...file, now: bytes === null ? null : Buffer.from(bytes).toString("utf8") };
    });
    return json({ planToken, ...filter, files } satisfies PlanView);
  });

  // An editor request can only name an existing conflict from this preview.
  // Never use file associations for arbitrary project files (e.g. .cmd).
  router.post("/api/sessions/:id/restore/editor", async ({ params, request }) => {
    const body = await request.json().catch(() => null) as { planToken?: unknown; file?: unknown } | null;
    const held = typeof body?.planToken === "string" ? plans.get(body.planToken) : undefined;
    const record = await openRecord(params.id!, live, "history");
    if (!held || held.sessionId !== record.session.id || Date.now() - held.made > PLAN_LIFETIME_MS) {
      throw new ApiError(409, "This preview is out of date. Preview the restore again.");
    }
    const file = held.plan.files.find(f => f.path === body?.file && f.result === "conflict" && f.current !== null);
    if (!file) throw new ApiError(400, "Choose an existing file in conflict from this preview.");
    const cwd = cwdOf(record.events);
    let full: string;
    try {
      const root = realpathSync(cwd);
      full = realpathSync(resolve(cwd, file.path));
      const rel = relative(root, full);
      if (!rel || rel.split(sep)[0] === ".." || isAbsolute(rel) || !statSync(full).isFile()) throw Error();
    } catch {
      throw new ApiError(409, "The conflict must still be a file in this project.");
    }
    const custom = process.env.QM_OPEN_COMMAND?.trim();
    if (!custom && process.platform !== "win32") throw new ApiError(400, "Set QM_OPEN_COMMAND to a text editor.");
    const command = custom ? openCommand(full, process.platform, custom)
      : [resolve(process.env.SystemRoot || "C:\\Windows", "System32", "notepad.exe"), full];
    try {
      Bun.spawn(command, { stdin: "ignore", stdout: "ignore", stderr: "ignore" }).unref();
    } catch {
      throw new ApiError(500, "Could not start the editor. Check QM_OPEN_COMMAND.");
    }
    return json({ opened: file.path });
  });

  router.post("/api/sessions/:id/restore", async ({ params, request }) => {
    const body = (await request.json().catch(() => ({}))) as { planToken?: unknown; partialFiles?: unknown };
    const record = await openRecord(params.id!, live, "history");
    const token = typeof body.planToken === "string" ? body.planToken : "";
    const held = plans.get(token);
    if (!held || held.sessionId !== record.session.id || Date.now() - held.made > PLAN_LIFETIME_MS) {
      throw new ApiError(409, "This preview is out of date. Preview the restore again.");
    }
    const cwd = cwdOf(record.events);
    const store = sessionStore(record.events, cwd);
    const partial = body.partialFiles === undefined ? [] : body.partialFiles;
    if (!Array.isArray(partial) || partial.some(file => typeof file !== "string")) {
      throw new ApiError(400, "partialFiles must be a list of paths in this preview.");
    }
    let plan: RestorePlan;
    try {
      plan = selectPartial(held.plan, partial);
    } catch {
      throw new ApiError(400, "Select only files with matching hunks in this preview.");
    }
    let files: RestoredFile[] = [];
    // Called only once the event can be recorded: the files are written under the same check.
    const fields = (): Restored => {
      files = applyRestore(plan, cwd, store);
      return { ...held.filter, toolCallIds: held.toolCallIds, files };
    };
    const running = live.get(record.session.id);
    try {
      let recorded = false;
      if (running) {
        try {
          running.recordBetweenTurns("restored", fields);
          recorded = true;
        } catch (error) {
          if (error instanceof TurnRunning) throw new ApiError(409, "A turn is running in this session. Restore when it ends.");
          // Ended meanwhile: its record is appended to as an ended session's.
          if (!(error instanceof SessionEnded)) throw error;
        }
      }
      if (!recorded) await appendToIdleRecord(findRecord(record.session.id), "restored", fields);
    } catch (error) {
      if (error instanceof RecordBusy) throw new ApiError(409, error.message);
      throw error;
    }
    plans.delete(token);
    return json({ ...held.filter, files } satisfies RestoreDone);
  });
}

function cwdOf(events: readonly SessionEvent[]): string {
  const start = events.find((event) => event.type === "session_start");
  if (!start) throw new ApiError(422, "the record has no session_start");
  return String(start.cwd);
}

function filterOf(body: { turn?: unknown; file?: unknown }): ChangeFilter {
  const { turn, file } = body;
  if (turn !== undefined && !(typeof turn === "number" && Number.isInteger(turn) && turn > 0)) throw new ApiError(400, "turn is a turn number, from 1");
  if (file !== undefined && !(typeof file === "string" && file.length > 0)) throw new ApiError(400, "file is a path");
  if (turn === undefined && file === undefined) throw new ApiError(400, "Say what to restore: a turn, a file, or both.");
  return { ...(turn !== undefined ? { turn } : {}), ...(file !== undefined ? { file } : {}) };
}

function scopeOf(filter: ChangeFilter): string {
  if (filter.toolCallIds) return "this job";
  return [filter.turn !== undefined ? `turn ${filter.turn}` : "", filter.file ?? ""].filter(Boolean).join(", ");
}

function forgetOld(plans: Map<string, HeldPlan>): void {
  const now = Date.now();
  for (const [token, held] of plans) if (now - held.made > PLAN_LIFETIME_MS) plans.delete(token);
  while (plans.size >= MAX_PLANS) plans.delete(plans.keys().next().value!);
}

/** A session's changes by turn and file, with their contents, and its restores. */
export function changesView(events: readonly SessionEvent[], store: CheckpointStore): ChangesView {
  const turns: ChangedTurn[] = [];
  const byKey = new Map<string, { file: ChangedFile; changes: ChangeToUndo[] }>();
  for (const change of changesOf(events)) {
    let turn = turns.at(-1);
    if (turn?.turn !== change.turn) turns.push((turn = { turn: change.turn, files: [] }));
    const shown = change.path.replaceAll("\\", "/");
    const key = `${change.turn}\n${process.platform === "win32" ? shown.toLowerCase() : shown}`;
    const known = byKey.get(key);
    if (known) {
      known.changes.push(change);
      continue;
    }
    const file: ChangedFile = { path: change.path, by: [], toolCallIds: [], before: change.before, after: change.after, stored: true };
    turn.files.push(file);
    byKey.set(key, { file, changes: [change] });
  }
  const text = (sha: string | null) => (sha === null ? null : store.get(sha)?.toString("utf8"));
  function withText(file: ChangedFile): ChangedFile {
    if (file.beforeUnavailable) return { ...file, stored: false, note: unavailableReason(file.beforeUnavailable) };
    if (!file.stored) return { ...file, note: "Not stored: a binary file, or over 10 MB." };
    const beforeText = text(file.before);
    const afterText = text(file.after);
    if (beforeText === undefined || afterText === undefined) return { ...file, note: "Its contents are missing from the checkpoint store." };
    return { ...file, beforeText, afterText };
  }
  for (const { file, changes } of byKey.values()) {
    file.by = [...new Set(changes.map((change) => change.by))];
    file.toolCallIds = [...new Set(changes.map((change) => change.toolCallId))];
    file.after = changes.at(-1)!.after;
    const unknown = changes.find(c => c.beforeUnavailable)?.beforeUnavailable;
    if (unknown) file.beforeUnavailable = unknown;
    file.stored = changes.every((change) => change.stored);
    Object.assign(file, withText(file));
  }
  const reviews = shellReviews(events).map(({ turn, note, toolCallId, files }) => ({
    turn, note, files: files.map(file => withText({ ...file, by: [], toolCallIds: [toolCallId] })),
  }));
  const restores = events
    .filter((event) => event.type === "restored")
    .map((event): RestoreSummary => {
      const files = (event.files as RestoredFile[] | undefined) ?? [];
      const count = (result: RestoredFile["result"]) => files.filter((file) => file.result === result).length;
      return {
        ...(typeof event.turn === "number" ? { turn: event.turn } : {}),
        ...(typeof event.file === "string" ? { file: event.file } : {}),
        applied: count("applied"),
        ...(files.some(f => f.partial) ? { partial: files.filter(f => f.partial).length } : {}),
        conflict: count("conflict"),
        skipped: count("skipped"),
        changed: count("changed"),
      };
    });
  return { git: sessionHasGit(events), turns, restores, ...(reviews.length ? { reviews } : {}) };
}
