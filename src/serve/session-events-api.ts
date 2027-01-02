import { join } from "node:path";
import { mkdirSync, watch, type FSWatcher } from "node:fs";
import { processIsAlive, runningIn } from "../running-mark.ts";
import { qmHome, sessionsDir } from "../paths.ts";
import { loadSettings } from "../settings.ts";
import { prepareLibrary } from "./history.ts";
import { listEntry, sessionList, summariseFile } from "../sessions.ts";
import type { EndReason } from "../events.ts";
import type { LiveChange, LiveSessions, LiveStatus } from "./live-sessions.ts";
import type { Router } from "./router.ts";
import { withStatus, type ServedListEntry } from "./sessions-api.ts";
import { foldersGit, type FolderGit } from "../workspace.ts";
import type { UpdateState, Updates } from "./update-api.ts";

/**
 * The session list's changes, for the app's sidebar (milestone four, ticket 08):
 *
 *   GET /api/sessions/events   a server-sent event stream (`text/event-stream`), one `data:` line of JSON per event:
 *     { type: "snapshot", sessions }        first, the list as GET /api/sessions gives its `sessions` (newest first)
 *     { type: "started", session }          a session this core started, continued or started from a Handoff (a list entry, `live` set)
 *                                           or a worker a running chief's `delegate` started (listed running, `brief` names its chief)
 *     { type: "status", id, status, busy, waitingFor?, writing? }  where a running session stands: "running" | "waiting"; `waitingFor`: a permission prompt or an extension's dialog; `busy` while a turn runs;
 *                                           `writing`: its current turn (or its last, until the next starts) changed files (a `file_changed` event, ticket 08)
 *     { type: "changed", session }          a running session switched model (ADR-0018), or got its title (its first message): its list entry, read from its record
 *                                           or a worker its chief started ended (its `delegate` result is in; milestone ten, ticket 07)
 *     { type: "ended", id, reason, session }  a session this core ran has ended; `session` is its list entry, read from its record
 *     { type: "deleted", id }               a session deleted through this core (DELETE /api/sessions/:id): drop it from the list
 *     { type: "folders", folders }          the git facts of folders the list's sessions work in (milestone eight, ticket 08),
 *                                           `{ [cwd]: { branch, worktreeOf?, repo? } | null }` (`FolderGit`, null outside git):
 *                                           every folder of the list's after the snapshot, and a session's folder after it is
 *                                           started or ended. Read then, never polled: a branch switched outside Quartermaster
 *                                           shows at the next such event, or when the page loads again.
 *     { type: "update", update }          self-update (update-api.ts): after the snapshot, and on every change; only when an `Updates` is given
 *
 * The snapshot and the subscription are taken in the same step, so no change
 * falls between them. Sessions run by another process (`qm run`) are in the
 * snapshot but their changes are not streamed. Registered before the routes
 * under `/api/sessions/:id`, so "events" is never taken for a session id.
 */

export type SessionListEvent =
  | { type: "worker-step"; id: string; action: string }
  | { type: "snapshot"; sessions: ServedListEntry[]; autoCollapseOutput?: boolean }
  | { type: "started"; session: ServedListEntry }
  | ({ type: "status"; id: string } & LiveStatus)
  | { type: "changed"; session: ServedListEntry }
  | { type: "ended"; id: string; reason: EndReason; session: ServedListEntry }
  | { type: "deleted"; id: string }
  | { type: "folders"; folders: Record<string, FolderGit | null> }
  | { type: "update"; update: UpdateState };

/** A live change as the stream tells it. */
function eventOf(change: LiveChange, sessions: LiveSessions): SessionListEvent {
  switch (change.type) {
    case "started":
      return { type: "started", session: withStatus(listEntry(summariseFile(change.live.record)), sessions) };
    case "status":
      // What it waits for goes too: a dialog's wait is told as such, not as a permission prompt's.
      return {
        type: "status",
        id: change.live.id,
        status: change.status,
        busy: change.busy,
        ...(change.background ? { background: change.background } : {}),
        ...(change.waitingFor ? { waitingFor: change.waitingFor } : {}),
        ...(change.writing ? { writing: true as const } : {}),
      };
    case "model":
      return { type: "changed", session: withStatus(listEntry(summariseFile(change.live.record)), sessions) };
    case "ended":
      return { type: "ended", id: change.live.id, reason: change.reason, session: listEntry(summariseFile(change.live.record)) };
  }
}

export function addSessionEventRoutes(router: Router, sessions: LiveSessions, updates?: Updates): void {
  router.get("/api/sessions/events", async () => {
    await prepareLibrary();
    const encoder = new TextEncoder();
    let stop = () => {};
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (event: SessionListEvent) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        const list = sessionList();
        let autoCollapseOutput = true;
        try { autoCollapseOutput = loadSettings().settings.desktop.autoCollapseOutput; }
        catch { /* A broken config must not prevent access to session history. */ }
        send({ type: "snapshot", ...(autoCollapseOutput ? { autoCollapseOutput } : {}), sessions: list.sessions.map((entry) => withStatus(entry, sessions)) });
        // Let the snapshot reach the window before starting Git processes.
        // Drain recent folders first, with at most four lookups in flight.
        const waiting = new Set<string>();
        let stopped = false;
        let draining = false;
        const drain = async () => {
          try {
            while (!stopped && waiting.size) {
              const batch = Array.from(waiting).slice(0, 4);
              for (const folder of batch) waiting.delete(folder);
              const facts = await foldersGit(batch);
              if (!stopped) send({ type: "folders", folders: facts });
            }
          } catch (error) {
            if (!stopped) console.error("qm serve: could not read folder details", error);
          } finally {
            draining = false;
          }
        };
        const tellFolders = (folders: string[]) => {
          for (const folder of folders) if (folder !== join(qmHome(), "chat")) waiting.add(folder);
          if (draining || stopped || !waiting.size) return;
          draining = true;
          setTimeout(() => void drain(), 0);
        };
        tellFolders(list.sessions.flatMap((entry) => (entry.cwd ? [entry.cwd] : [])));
        let stopUpdates = () => {};
        if (updates) {
          send({ type: "update", update: updates.get() });
          stopUpdates = updates.watch((update) => {
            try {
              send({ type: "update", update });
            } catch {
              stop();
            }
          });
        }
        // Running sessions known to have their title (the first line of the first message), so their records are read for it no more.
        const titled = new Set(list.sessions.flatMap((entry) => (entry.title !== undefined ? [entry.id] : [])));
        const failed = new Set(list.sessions.filter(entry => entry.failed).map(entry => entry.id));
        // The first message is recorded just after its turn is told to run: looked for again, so the name does not wait for the turn's end.
        const looking = new Set<string>();
        const lookForTitle = (live: { id: string; record: string }, tries = 10) => {
          if (tries === 10 && looking.has(live.id)) return;
          looking.add(live.id);
          setTimeout(() => {
            if (stopped || titled.has(live.id)) return void looking.delete(live.id);
            try {
              const entry = listEntry(summariseFile(live.record));
              if (entry.title !== undefined) {
                titled.add(live.id);
                send({ type: "changed", session: withStatus(entry, sessions) });
              } else if (tries > 1) return lookForTitle(live, tries - 1);
            } catch {
              // Unreadable for a moment, or the stream has closed: the next change in where it stands looks again.
            }
            looking.delete(live.id);
          }, 300);
        };
        // The runner creates a .running marker before its first record, and
        // removes it after the last append. Watch only external records.
        // Throttle long bursts without scanning unrelated sessions or polling.
        const local = new Set(list.sessions.filter(e => sessions.get(e.id) || sessions.workerRunning(e.id)).map(e => e.id));
        const external = new Set(list.sessions.filter(e => !local.has(e.id) && e.status === "interrupted" && !e.recoverable).map(e => e.id));
        // A crashed external app leaves its marker untouched, so no file event
        // announces the exit. Probe only known owners, never the session history.
        const owners = new Map<string, number>();
        const reconcile = setInterval(() => {
          for (const id of external) {
            if (stopped || sessions.get(id) || sessions.workerRunning(id)) continue;
            const pid = owners.get(id) ?? runningIn(id);
            if (pid && processIsAlive(pid)) { owners.set(id, pid); continue; }
            owners.delete(id);
            try {
              const entry = withStatus(listEntry(summariseFile(join(folder, id + ".jsonl"))), sessions);
              if (!entry.external) {
                external.delete(id);
                send({ type: "changed", session: entry });
              }
            } catch { /* The record may have been removed. */ }
          }
        }, 15000);
        const dirty = new Map<string, ReturnType<typeof setTimeout>>();
        const folder = sessionsDir();
        let watcher: FSWatcher | undefined;
        try {
          mkdirSync(folder, { recursive: true });
          watcher = watch(folder, { persistent: false }, (_, name) => {
            const match = name && /^([\w-]+)\.(running|jsonl)$/.exec(name);
            if (!match || stopped) return;
            const id = match[1]!;
            if (dirty.has(id) || (match[2] === "jsonl" && !external.has(id))) return;
            dirty.set(id, setTimeout(() => {
              dirty.delete(id);
              if (match[2] === "running") owners.delete(id);
              if (stopped || sessions.get(id) || sessions.workerRunning(id)) return;
              try {
                const entry = listEntry(summariseFile(join(folder, id + ".jsonl")));
                if (entry.id !== id) return;
                if (entry.status === "interrupted" && !entry.recoverable) external.add(id);
                else {
                  external.delete(id);
                  owners.delete(id);
                  if (local.delete(id)) return;
                }
                send({ type: "changed", session: withStatus(entry, sessions) });
              } catch { /* A deleted record or a mark preceding its first line. */ }
            }, 250));
          });
          watcher.on("error", () => watcher?.close());
        } catch { /* Network volumes may not support file watching. */ }
        stop = sessions.watch((change) => {
          local.add(change.live.id);
          external.delete(change.live.id);
          const events: SessionListEvent[] = [];
          try {
            events.push(eventOf(change, sessions));
            // A session's title comes with its first message, which is recorded as its turn runs: looked for at each change in where it stands until found.
            if (change.type === "status" && (!change.busy || !titled.has(change.live.id))) {
              const entry = listEntry(summariseFile(change.live.record));
              if ((change.live.lead && !change.busy) || (!titled.has(entry.id) && entry.title !== undefined) || failed.has(entry.id) !== !!entry.failed) {
                if (entry.failed) failed.add(entry.id); else failed.delete(entry.id);
                events.push({ type: "changed", session: withStatus(entry, sessions) });
              } else if (change.live.busy) lookForTitle(change.live);
            }
          } catch (error) {
            // A record unreadable for a moment must not break the session that changed.
            console.error(`qm serve: the session list stream could not tell a change: ${(error as Error).message ?? error}`);
            if (events.length === 0) return;
          }
          try {
            for (const event of events) {
              send(event);
              if ("session" in event && event.session.title !== undefined) titled.add(event.session.id);
            }
            // A session started or ended in a folder: its git facts read again (a branch may have changed meanwhile).
            if (change.type === "started" || change.type === "ended") tellFolders([change.live.cwd]);
          } catch {
            // The stream has closed under us (the core is stopping): stop listening.
            stop();
          }
        });
        const stopSessions = stop;
        // Workers (milestone ten, ticket 07): one started is listed running; one ended is told as its record now reads.
        // A chief need not have a tab open. Forward only changes to the
        // short action or a completed tool, never the streamed text, arguments or output.
        const observing = new Map<string, () => void>();
        const actions = new Map<string, string>();
        function observe(chief: string) {
          if (observing.has(chief)) return;
          const live = sessions.get(chief);
          if (!live) return;
          const unsubscribe = live.subscribe(event => {
            if (event.type === "session_ended") {
              unsubscribe();
              observing.delete(chief);
            } else if (event.type === "worker_activity" && sessions.workerRunning(event.workerId)) {
              const action = event.activity.action.split(" · ", 1)[0]!;
              const revision = (event.activity.completedSteps ?? 0) + " " + action;
              if (actions.get(event.workerId) !== revision) {
                actions.set(event.workerId, revision);
                send({ type: "worker-step", id: event.workerId, action });
              }
            }
          });
          observing.set(chief, unsubscribe);
        }
        for (const entry of list.sessions) if (entry.brief && sessions.workerRunning(entry.id)) observe(entry.brief.chief);
        const stopWorkers = sessions.watchWorkers((change) => {
          local.add(change.id);
          external.delete(change.id);
          if (change.type === "started") observe(change.chief);
          if (change.type === "ended") actions.delete(change.id);
          let entry: ServedListEntry;
          try {
            entry = withStatus(listEntry(summariseFile(change.record)), sessions);
          } catch (error) {
            console.error(`qm serve: the session list stream could not tell worker ${change.id}: ${(error as Error).message ?? error}`);
            return;
          }
          try {
            send(change.type === "started" ? { type: "started", session: entry } : { type: "changed", session: entry });
          } catch {
            stop();
          }
        });
        const stopDeletions = sessions.watchDeletions((id) => {
          try {
            send({ type: "deleted", id });
          } catch {
            stop();
          }
        });
        stop = () => {
          stopped = true;
          clearInterval(reconcile);
          watcher?.close();
          for (const timer of dirty.values()) clearTimeout(timer);
          waiting.clear();
          stopSessions();
          stopWorkers();
          for (const unsubscribe of observing.values()) unsubscribe();
          stopDeletions();
          stopUpdates();
        };
      },
      cancel() {
        stop();
      },
    });
    return new Response(stream, { headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store" } });
  });
}
