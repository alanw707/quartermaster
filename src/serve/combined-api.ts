import { briefText } from "../workers/jobs.ts";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { sha256 } from "../checkpoints/store.ts";
import { sessionStore } from "../checkpoints/session-store.ts";
import type { RestoredFile } from "../checkpoints/restore.ts";
import { verdictView, type VerdictView } from "../checks/view.ts";
import { appendAllToIdleRecord, RecordBusy, type NewEvent, type SessionEvent } from "../record.ts";
import { textOf } from "../message-text.ts";
import { findRecord } from "../reprint.ts";
import { costReport } from "../sessions.ts";
import { GitFailed, isInside, removeWorktree } from "../workspace.ts";
import {
  acceptedCounts,
  acceptWorker,
  compared,
  conflictsBetween,
  planAccept,
  workerFiles,
  type AcceptDone,
  type AcceptFile,
  type AcceptPlan,
  type WorkerConflict,
  type WorkerFile,
} from "../workers/combined.ts";
import { SessionEnded, TurnRunning, type LiveSessions } from "./live-sessions.ts";
import { ApiError, json, type Router } from "./router.ts";
import { openRecord } from "./sessions-api.ts";

/**
 * The Combined view (milestone ten, ticket 06; ADR-0023): every worker of a chief's `delegate` call with its
 * diff, verdict and cost, the conflicts between workers highlighted, and the developer's Accept and Discard.
 *
 *   GET  /api/sessions/:id/combined                         the session's `delegate` calls → { calls: [{ toolCallId, workers, writing }] }
 *   GET  /api/sessions/:id/combined/:callId                 one call's Combined view (`CombinedView`); `pending` while it runs
 *   POST /api/sessions/:id/combined/:callId/accept/plan     { workerId } → the accept worked out per file: applied (the
 *                                                           chief's file now and after), conflict (the worker's hunks that
 *                                                           do not apply, the chief's lines there) or skipped (why); nothing
 *                                                           written. Its `planToken` carries it out.
 *   POST /api/sessions/:id/combined/:callId/accept          { planToken } → writes the applied files (each re-checked against its
 *                                                           hash), records `file_changed { by: "worker" }` for each and then
 *                                                           `worker_accepted` in the chief's record, then starts the chief's
 *                                                           checks (a chief running here with checks) → `AcceptDone`.
 *                                                           409 while the chief's turn runs.
 *   POST /api/sessions/:id/combined/:callId/discard         { workerId, revision } → removes the worker's worktree and its branch, its
 *                                                           changes with them (the app asks first), and records `worker_discarded`.
 *
 * A plan is kept in memory for half an hour, and used once.
 */

/** A worker's file in the view: its path in the worktree, its text at the start head and now (null: no file). */
export type CombinedFile = { path: string; before: string | null; after: string | null; binary?: true; conflict: boolean };

export type CombinedWorker = {
  workerId: string;
  job: number;
  provider: string;
  model: string;
  access: "read" | "write";
  brief?: string;
  report?: string;
  state: "reported" | "stopped" | "cancelled" | "failed";
  worktree?: { path: string; branch: string; startHead: string; exists: boolean };
  files: CombinedFile[];
  /** Identifies the reviewed Git changes, including binary files. */
  revision?: string;
  /** Why its files could not be read, when they could not. */
  note?: string;
  verdict?: VerdictView;
  cost: string;
  /** Its last accept's counts, if it was accepted. */
  accepted?: ReturnType<typeof acceptedCounts>;
  discarded?: boolean;
};

type Unstarted = { job: number; problem: string; worktree?: string; brief?: string };
type PendingAssignment = { job: number; brief?: string; state: CombinedWorker["state"] | "running" | "waiting"; report?: string };
export type CombinedView = { assignments?: PendingAssignment[]; problem?: string; unstarted?: Unstarted[]; toolCallId: string; pending: boolean; workers: CombinedWorker[]; conflicts: WorkerConflict[] };

export type AcceptPlanView = { planToken: string; workerId: string; job: number; files: AcceptFile[] };

export type DelegateCall = { progress?: string; toolCallId: string; workers: number; writing: number; title?: string; reported: number };

function assignmentBriefs(events: readonly SessionEvent[]) {
  const briefs = new Map<string, (string | undefined)[]>();
  for (const event of events) {
    if (event.type !== "desktop_assignment" && !(event.type === "tool_call" && (event.inner ?? event.name) === "delegate")) continue;
    const outer = event.arguments as { jobs?: unknown; arguments?: { jobs?: unknown } } | undefined;
    const args = event.inner === "delegate" ? outer?.arguments : outer;
    const jobs = event.type === "desktop_assignment" ? event.jobs : args?.jobs;
    if (typeof event.toolCallId !== "string" || !Array.isArray(jobs)) continue;
    briefs.set(event.toolCallId, jobs.map(job => {
      const brief = typeof job?.brief === "string" ? job.brief.trim() : "";
      if (!brief) return undefined;
      const files = Array.isArray(job.files) ? job.files.filter((file: unknown): file is string => typeof file === "string") : [];
      return briefText({ brief, files });
    }));
  }
  return briefs;
}

type DetailsWorker = {
  job: number;
  sessionId?: string;
  provider: string;
  model: string;
  ok: boolean;
  problem?: string;
  access?: "read" | "write";
  worktree?: { path: string; branch: string; startHead: string };
  stopped?: string;
  cancelled?: boolean;
};

const PLAN_LIFETIME_MS = 30 * 60 * 1000;
const MAX_PLANS = 50;

type HeldPlan = { sessionId: string; toolCallId: string; workerId: string; job: number; plan: AcceptPlan; revision: string; made: number };

/** The workers a `delegate` call's result names (`details.workers`); undefined while the call has no result. */
export function delegateWorkers(events: readonly SessionEvent[], toolCallId: string): DetailsWorker[] | undefined {
  const result = events.find((event) => !(event.message as any)?.details?.pending && (event.type === "tool_result" || event.type === "desktop_workers") && (event.message as any)?.toolCallId === toolCallId && (event.message as any)?.toolName === "delegate");
  if (!result) return undefined;
  const workers = (result.message as any)?.details?.workers;
  return Array.isArray(workers) ? (workers as DetailsWorker[]) : [];
}

/** The session's `delegate` calls that have a result, in order. */
export function delegateCalls(events: readonly SessionEvent[]): DelegateCall[] {
  const assignments = assignmentBriefs(events);
  return events
    .filter((event) => !(event.message as any)?.details?.pending && (event.type === "tool_result" || event.type === "desktop_workers") && (event.message as any)?.toolName === "delegate")
    .map((event) => {
      const workers = ((event.message as any)?.details?.workers ?? []) as DetailsWorker[];
      const toolCallId = String((event.message as any).toolCallId);
      const title = assignments.get(toolCallId)?.find(Boolean)?.replace(/\s+/g, " ");
      return { toolCallId, workers: workers.length, writing: workers.filter(w => w.worktree).length,
        reported: workers.filter(w => stateOf(w) === "reported").length, ...(title ? { title: title.length > 88 ? title.slice(0, 87) + "…" : title } : {}) };
    });
}

const stateOf = (w: DetailsWorker): CombinedWorker["state"] => (w.cancelled ? "cancelled" : w.stopped ? "stopped" : w.ok ? "reported" : "failed");

const text = (bytes: Uint8Array | null) => (bytes === null ? null : Buffer.from(bytes).toString("utf8"));

/** The Combined view of one call: each worker's files, verdict and cost, what the chief did with it, and the conflicts between them. */
export async function combinedView(events: readonly SessionEvent[], toolCallId: string): Promise<CombinedView> {
  const listed = delegateWorkers(events, toolCallId);
  if (!listed) {
    const at = events.findLastIndex(e => (e.type === "desktop_assignment" && e.toolCallId === toolCallId) ||
      (e.type === "tool_result" && (e.message as { toolCallId?: string })?.toolCallId === toolCallId));
    if (at >= 0 && events.slice(at + 1).some(e => e.type === "session_end" || e.type === "session_resumed")) {
      return { toolCallId, pending: false, workers: [], conflicts: [], problem: "Assignment interrupted before reports were collected. Check worker sessions before retrying." };
    }
    return { toolCallId, pending: true, workers: [], conflicts: [] };
  }
  const briefs = assignmentBriefs(events).get(toolCallId);
  if (!listed.length) {
    const failed = events.find(event => (event.type === "tool_result" || event.type === "desktop_workers") && (event.message as { toolCallId?: string; isError?: boolean } | undefined)?.toolCallId === toolCallId && (event.message as { isError?: boolean }).isError);
    const problem = textOf((failed?.message as { content?: unknown } | undefined)?.content).trim();
    if (problem) return { toolCallId, pending: false, workers: [], conflicts: [], problem };
  }
  const filesOf = new Map<string, WorkerFile[]>();
  const workers: CombinedWorker[] = [];
  const unstarted: Unstarted[] = [];
  for (const w of listed) {
    const brief = briefs?.[w.job - 1];
    if (!w.sessionId) {
      unstarted.push({ job: w.job, problem: w.problem || "The worker did not start.", worktree: w.worktree?.path, ...(brief ? { brief } : {}) });
      continue;
    }
    const id = w.sessionId;
    let workerEvents: SessionEvent[] = [];
    let cost = "";
    try {
      // Off the event loop for a large record, and without its request bodies: only its report and cost are read.
      const worker = await openRecord(id, undefined, "history");
      workerEvents = worker.events;
      cost = costReport(worker.summary).total.costText;
    } catch {
      cost = "unknown: its record cannot be read";
    }
    const accepts = events.filter((event) => event.type === "worker_accepted" && event.workerId === id);
    const discarded = events.some((event) => event.type === "worker_discarded" && event.workerId === id);
    const exists = w.worktree && !discarded ? existsSync(w.worktree.path) : false;
    const recorded = workerEvents.find(event => event.type === "worker_report" && event.toolCallId === toolCallId && event.job === w.job);
    const report = typeof recorded?.text === "string" ? recorded.text : w.problem?.trim();
    const worker: CombinedWorker = {
      workerId: id,
      job: w.job,
      provider: w.provider,
      model: w.model,
      access: w.access ?? (w.worktree ? "write" : "read"),
      state: stateOf(w),
      ...(brief ? { brief } : {}),
      ...(report ? { report } : {}),
      ...(w.worktree ? { worktree: { ...w.worktree, exists } } : {}),
      files: [],
      ...(workerEvents.length > 0 ? { verdict: verdictView(workerEvents) } : {}),
      cost,
      ...(accepts.length > 0 ? { accepted: acceptedCounts((accepts.at(-1)!.files as RestoredFile[] | undefined) ?? []) } : {}),
      ...(discarded ? { discarded: true } : {}),
    };
    if (w.worktree && exists) {
      try {
        const files = await workerFiles(w.worktree.path, w.worktree.startHead);
        worker.revision = revisionOf(files);
        filesOf.set(id, files);
        worker.files = files.map((file) => {
          const c = compared(file);
          return { path: file.path, before: c.binary ? null : text(file.base), after: c.binary ? null : text(file.theirs), ...(c.binary ? { binary: true as const } : {}), conflict: false };
        });
      } catch (error) {
        worker.note = `Its changes cannot be read: ${error instanceof Error ? error.message : String(error)}`;
      }
    } else if (w.worktree) {
      worker.note = discarded ? "Discarded: its worktree and branch are removed." : "Its worktree is gone.";
    }
    workers.push(worker);
  }
  // Only workers whose changes are still there to accept are compared.
  const conflicts = conflictsBetween([...filesOf].map(([workerId, files]) => ({ workerId, files: files.map(compared) })));
  const key = (path: string) => (process.platform === "win32" ? path.toLowerCase() : path);
  for (const conflict of conflicts) {
    for (const worker of workers) {
      if (!conflict.workers.includes(worker.workerId)) continue;
      for (const file of worker.files) if (key(file.path) === key(conflict.path)) file.conflict = true;
    }
  }
  return { toolCallId, pending: false, workers, conflicts, ...(unstarted.length ? { unstarted } : {}) };
}

function cwdOf(events: readonly SessionEvent[]): string {
  const start = events.find((event) => event.type === "session_start");
  if (!start) throw new ApiError(422, "the record has no session_start");
  return String(start.cwd);
}

// workerFiles returns sorted paths. Hash raw bytes so an empty file and a deletion differ.
function revisionOf(files: WorkerFile[]): string {
  return sha256(JSON.stringify(files.map(({ path, base, theirs }) => [path, base && sha256(base), theirs && sha256(theirs)])));
}

type WritingWorker = DetailsWorker & { sessionId: string; worktree: NonNullable<DetailsWorker["worktree"]> };

async function changesOf(worker: WritingWorker): Promise<WorkerFile[]> {
  try {
    return await workerFiles(worker.worktree.path, worker.worktree.startHead);
  } catch (error) {
    if (error instanceof GitFailed) throw new ApiError(409, error.message);
    throw error;
  }
}

function forgetOld(plans: Map<string, HeldPlan>): void {
  const now = Date.now();
  for (const [token, held] of plans) if (now - held.made > PLAN_LIFETIME_MS) plans.delete(token);
  while (plans.size >= MAX_PLANS) plans.delete(plans.keys().next().value!);
}

export function addCombinedRoutes(router: Router, live: LiveSessions): void {
  const plans = new Map<string, HeldPlan>();

  // Exclude concurrent confirmations across tabs, including discard during an accept.
  const changing = new Set<string>();
  async function withReviewedChanges(id: string, worker: WritingWorker, revision: unknown, act: () => Promise<Response>) {
    if (changing.has(id)) throw new ApiError(409, "Another worker review is in progress. Refresh the Workers tab.");
    if (typeof revision !== "string") throw new ApiError(409, "Review the worker’s changes before continuing.");
    changing.add(id);
    try {
      if (revisionOf(await changesOf(worker)) !== revision) throw new ApiError(409, "The worker’s files changed. Review the latest changes and try again.");
      if (live.workerRunning(worker.sessionId) || live.get(id)?.busy) throw new ApiError(409, "A turn is running. Try again when it ends.");
      return await act();
    } finally {
      changing.delete(id);
    }
  }

  /** The chief's record, the call's workers, and the one asked for; 404s for a call or worker it does not have. */
  const workerOf = async (id: string, callId: string, workerId: unknown) => {
    const record = await openRecord(id, live, "history");
    const listed = delegateWorkers(record.events, callId);
    if (!listed) throw new ApiError(404, `no finished delegate call "${callId}" in session ${record.session.id}`);
    if (typeof workerId !== "string" || !workerId) throw new ApiError(400, "workerId names the worker");
    const worker = listed.find((w) => w.sessionId === workerId);
    if (!worker) throw new ApiError(404, `no worker "${workerId}" in delegate call ${callId}`);
    if (!worker.worktree) throw new ApiError(409, `worker ${workerId} was a read-only job: it has no changes to accept or discard`);
    if (record.events.some((event) => event.type === "worker_discarded" && event.workerId === workerId)) {
      throw new ApiError(409, "This worker has already been discarded.");
    }
    if (!existsSync(worker.worktree.path)) throw new ApiError(409, `the worktree of worker ${workerId} is gone (${worker.worktree.path})`);
    return { record, worker: worker as WritingWorker };
  };

  /** Record events in the chief's record: through its live session between turns, else as an idle record's. */
  const recordInChief = async (sessionId: string, make: () => readonly NewEvent[]) => {
    const running = live.get(sessionId);
    try {
      if (running) {
        try {
          return running.recordAllBetweenTurns(make);
        } catch (error) {
          if (error instanceof TurnRunning) throw new ApiError(409, "A turn is running in the chief. Try again when it ends.");
          // Ended meanwhile: its record is appended to as an ended session's.
          if (!(error instanceof SessionEnded)) throw error;
        }
      }
      return await appendAllToIdleRecord(findRecord(sessionId), make);
    } catch (error) {
      if (error instanceof RecordBusy) throw new ApiError(409, error.message);
      throw error;
    }
  };

  router.get("/api/sessions/:id/combined", async ({ params }) => {
    const record = await openRecord(params.id!, live, "history");
    const calls = delegateCalls(record.events);
    const progress = live.get(params.id!)?.workerProgress;
    if (progress?.size) {
      const briefs = assignmentBriefs(record.events);
      for (const call of calls) progress.delete(call.toolCallId);
      for (const [toolCallId, group] of progress) {
        const jobs = briefs.get(toolCallId);
        const rows = [...group.values()];
        const title = jobs?.find(Boolean)?.replace(/\s+/g, " ").slice(0, 88);
        calls.push({ toolCallId, title, workers: jobs?.length || group.size, writing: 0,
          reported: rows.filter(row => row.type === "worker_ended" && row.outcome === "reported").length,
          progress: rows.map(row => row.job + row.type).join(",") });
      }
    }
    return json({ calls });
  });

  router.get("/api/sessions/:id/combined/:callId", async ({ params }) => {
    const record = await openRecord(params.id!, live, "history");
    const view = await combinedView(record.events, params.callId!);
    const group = live.get(params.id!)?.workerProgress.get(params.callId!);
    if (view.pending && group) {
      const briefs = assignmentBriefs(record.events).get(params.callId!) ?? [];
      view.assignments = await Promise.all(Array.from({ length: Math.max(briefs.length, ...group.keys()) }, async (_, i): Promise<PendingAssignment> => {
        const job = i + 1;
        const row = group.get(job);
        const brief = briefs[i];
        if (!row || row.type === "worker_started") return { job, brief, state: row ? "running" : "waiting" };
        let report: string | undefined;
        try {
          const event = (await openRecord(row.workerId, undefined, "history")).events.find(e => e.type === "worker_report" && e.toolCallId === row.toolCallId && e.job === job);
          if (typeof event?.text === "string") report = event.text;
        } catch { /* The combined result can still provide a failure reason later. */ }
        return { job, brief, state: row.outcome, report };
      }));
    }
    return json(view);
  });

  router.post("/api/sessions/:id/combined/:callId/accept/plan", async ({ params, request }) => {
    const body = (await request.json().catch(() => ({}))) as { workerId?: unknown };
    const { record, worker } = await workerOf(params.id!, params.callId!, body.workerId);
    if (live.workerRunning(worker.sessionId)) throw new ApiError(409, `worker ${worker.sessionId} is still running`);
    const files = await changesOf(worker);
    if (files.length === 0) throw new ApiError(404, `worker ${worker.sessionId} changed nothing, so there is nothing to accept`);
    const plan = planAccept(files, cwdOf(record.events));
    forgetOld(plans);
    const planToken = randomBytes(16).toString("hex");
    plans.set(planToken, { sessionId: record.session.id, toolCallId: params.callId!, workerId: worker.sessionId, job: worker.job, plan, revision: revisionOf(files), made: Date.now() });
    return json({ planToken, workerId: worker.sessionId, job: worker.job, files: plan.files } satisfies AcceptPlanView);
  });

  router.post("/api/sessions/:id/combined/:callId/accept", async ({ params, request }) => {
    const body = (await request.json().catch(() => ({}))) as { planToken?: unknown };
    const record = await openRecord(params.id!, live, "history");
    const token = typeof body.planToken === "string" ? body.planToken : "";
    const held = plans.get(token);
    if (!held || held.sessionId !== record.session.id || held.toolCallId !== params.callId || Date.now() - held.made > PLAN_LIFETIME_MS) {
      throw new ApiError(409, "This preview is out of date. Preview the accept again.");
    }
    plans.delete(token);
    const { worker } = await workerOf(record.session.id, held.toolCallId, held.workerId);
    return withReviewedChanges(record.session.id, worker, held.revision, async () => {
      const cwd = cwdOf(record.events);
      const running = live.get(record.session.id);
      const done: AcceptDone = await acceptWorker(
        held.plan,
        { workerId: held.workerId, job: held.job, toolCallId: held.toolCallId },
        {
          cwd,
          store: sessionStore(record.events, cwd),
          record: (make) => recordInChief(record.session.id, make),
          // The chief's checks run on the combined state, as Verify runs them: told on its stream, recorded in its record.
          ...(running?.hasChecks
            ? {
                runChecks: () => {
                  try {
                    running.verify();
                    return "started" as const;
                  } catch (error) {
                    // A turn began, or the session ended, since the accept was recorded: the checks wait for Verify.
                    if (error instanceof TurnRunning || error instanceof SessionEnded) return "not run" as const;
                    throw error;
                  }
                },
              }
            : {}),
        },
      );
      return json({ workerId: held.workerId, ...done });
    });
  });

  router.post("/api/sessions/:id/combined/:callId/discard", async ({ params, request }) => {
    const body = (await request.json().catch(() => ({}))) as { workerId?: unknown; revision?: unknown };
    const { record, worker } = await workerOf(params.id!, params.callId!, body.workerId);
    if (live.workerRunning(worker.sessionId)) throw new ApiError(409, `worker ${worker.sessionId} is still running; cancel it first`);
    return withReviewedChanges(record.session.id, worker, body.revision, async () => {
      const user = live.list().find((session) => isInside(session.cwd, worker.worktree.path));
      if (user) throw new ApiError(409, `session ${user.id} is working in ${worker.worktree.path}`);
      let branchRemoved: boolean;
      try {
        ({ branchRemoved } = await removeWorktree(worker.worktree.path, worker.worktree.branch, { force: true }));
      } catch (error) {
        if (error instanceof GitFailed) throw new ApiError(409, error.message);
        throw error;
      }
      for (const [token, held] of plans) if (held.workerId === worker.sessionId) plans.delete(token);
      const fields = { toolCallId: params.callId!, workerId: worker.sessionId, job: worker.job, worktree: worker.worktree.path, branch: worker.worktree.branch, branchRemoved };
      await recordInChief(record.session.id, () => [{ type: "worker_discarded", fields }]);
      return json({ workerId: worker.sessionId, removed: worker.worktree.path, branchRemoved });
    });
  });
}
