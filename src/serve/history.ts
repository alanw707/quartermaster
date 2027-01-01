import { statSync } from "node:fs";
import { LARGE_RECORD_BYTES } from "../session-index.ts";
import { COMPILED } from "../version.ts";
import { hasIndex, recordPaths, recordRevision } from "../sessions.ts";
import { executeHistory, reportModes, type HistoryWork } from "./history-work.ts";
import { processStarted } from "../running-mark.ts";

type HistoryResult = Awaited<ReturnType<typeof executeHistory>>;

// Serialize large parses on one worker. A missing worker or an unreadable
// index falls back to the ordinary reader, which owns damage diagnostics.
function lane({ smol = false } = {}) {
  type BackgroundWorker = Worker & Pick<Bun.Worker, "ref" | "unref">;
  let worker: BackgroundWorker | undefined;
  let tail = Promise.resolve();
  let idle: ReturnType<typeof setTimeout> | undefined;
  function close() {
    worker?.terminate();
    worker = undefined;
  }

  return (work: HistoryWork) => {
    const done = tail.then(() => new Promise<HistoryResult>((resolve, reject) => {
      clearTimeout(idle);
      // Locks the Worker takes must name this process's start, not the Worker's (#104).
      worker ??= new Worker(new URL(COMPILED ? "./serve/history-worker.ts" : "./history-worker.ts", import.meta.url).href,
        { smol, env: { ...process.env, QM_PROCESS_STARTED: processStarted() ?? "" } }) as BackgroundWorker;
      worker.ref();
      worker.onmessage = ({ data }) => {
        worker?.unref();
        idle = setTimeout(close, 30_000);
        idle.unref();
        if (data.failed) reject(new Error("Index read failed"));
        else resolve(data.result);
      };
      worker.onerror = () => {
        close();
        reject(new Error("Index worker failed"));
      };
      worker.postMessage(work);
    }));
    tail = done.then(() => {}, () => {});
    return done;
  };
}

const background = lane({ smol: true });
// Share one tokenizer vocabulary and digest cache across analytical views.
const reports = lane({ smol: true });

const builders = [background, lane({ smol: true }), lane({ smol: true })];

let preparing: Promise<void> | undefined;
export function prepareLibrary() {
  if (!preparing) preparing = prepare().finally(() => { preparing = undefined; });
  return preparing;
}

async function prepare() {
  const library = recordPaths();
  const paths = library.filter(path => {
    try { return !hasIndex(path, recordRevision(path)); } catch { return false; }
  });
  if (!paths.length) {
    // Start the reader while the sidebar paints, without delaying its snapshot.
    if (library.some(path => (statSync(path, { throwIfNoEntry: false })?.size ?? 0) > 1024 * 1024)) {
      void background({ mode: "index", paths: [] }).catch(() => {});
    }
    return;
  }
  // Reuse one builder for interactive opens instead of starting another
  // worker on the user's first click. Bound simultaneous scans to three.
  const files = paths.map(path => ({ path, size: statSync(path, { throwIfNoEntry: false })?.size ?? 0 }));
  const total = files.reduce((sum, file) => sum + file.size, 0);
  if (total < 1024 * 1024) return;
  if (total <= 64 * 1024 * 1024) {
    await background({ mode: "index", paths }).catch(() => {});
    return;
  }
  const batches = builders.map(run => ({ run, paths: [] as string[], bytes: 0 }));
  for (const file of files.sort((a, b) => b.size - a.size)) {
    const batch = batches.reduce((a, b) => a.bytes <= b.bytes ? a : b);
    batch.paths.push(file.path);
    batch.bytes += file.size;
  }
  await Promise.allSettled(batches.filter(b => b.paths.length).map(b => b.run({ mode: "index", paths: b.paths })));
}

const maintenance = lane();
export function recoverTrash(work: Extract<HistoryWork, { mode: "trash-recovery" | "restore-recovery" | "empty-trash" }>) {
  return maintenance(work);
}

const reads = new Map<string, Promise<HistoryResult>>();
export function historyRead(work: Exclude<HistoryWork, {mode: "warm" | "index" | "trash-recovery" | "restore-recovery" | "empty-trash"}>) {
  const key = JSON.stringify(work);
  const pending = reads.get(key);
  if (pending) return pending;
  const read = (async () => {
    try {
      if (work.mode === "agent-report" || work.mode === "worktree-usage" || work.mode === "trash-preview") return await reports(work);
      // Initialize only the vocabulary during a large archive open. No request
      // bodies or output files are inspected until the user asks for a report.
      if (work.mode === "history" && statSync(work.path).size > LARGE_RECORD_BYTES)
        void reports({ mode: "warm" }).catch(() => {});
      if (work.mode === "context" || work.mode === "overview" || work.mode === "inspect") return await reports(work);
      if (reportModes.some(mode => mode === work.mode)) return await reports(work);
      if (work.mode === "part" || work.mode === "raw" || statSync(work.path).size > 1024 * 1024) return await background(work);
      return executeHistory(work);
    } catch { return undefined; }
  })().finally(() => reads.delete(key));
  reads.set(key, read);
  return read;
}
