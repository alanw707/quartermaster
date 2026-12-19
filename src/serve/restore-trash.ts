import { evidence } from "./storage-evidence.ts";
import { createHash } from "node:crypto";
import { closeSync, constants, copyFileSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmdirSync, rmSync, unlinkSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { basename, join } from "node:path";
import { replaceFile, withFileLock } from "../file-update.ts";
import { lockOwnerGone, runningAt } from "../running-mark.ts";
import { firstLines, lastEnd, readContinuationRecord, type SessionEvent } from "../record.ts";

export const validRestoreId = (name: string) => /^[a-zA-Z0-9_-]+$/.test(name);

/**
 * What a restore in progress has promised to put back (#104), kept beside the lock until it finishes.
 * `prepare`: the restore holds its locks and is checking the selection; nothing has been placed yet.
 * `publish`: copies are being placed in sessions; every original is still in Trash.
 * `cleanup`: every copy was placed and verified; originals in Trash are being removed.
 * A journal left behind names an interrupted restore, which recoverRestore can settle.
 */
export type RestoreJournal = { phase: "prepare" | "publish" | "cleanup"; stage: string; ids: string[]; files: string[]; folders: string[] };
/** Thrown when a restore stops with copies it cannot account for: its journal stays for recovery. */
class Unsettled extends Error {}
/** Whether a restore journal is waiting to be settled. Nothing else may restore or empty Trash meanwhile. */
export function journalPending(home: string) {
  return !!stat(journalPath(home));
}

/**
 * An interrupted restore, if a journal names one: its phase (none when the journal is damaged) and
 * whether it can be settled now, which needs every lock it left to name a process that is gone.
 * A restore still running in another window has a journal too, and is never recoverable.
 */
export function restoreStatus(home: string): { phase?: RestoreJournal["phase"]; recoverable: boolean } | undefined {
  let journal: RestoreJournal | undefined;
  try { journal = readJournal(home); } catch { return { recoverable: false }; }
  if (!journal) return undefined;
  const live = join(home, "sessions");
  const free = (lock: string) => !stat(lock) || lockOwnerGone(lock);
  return { phase: journal.phase, recoverable: free(join(home, "restore-trash.lock")) && journal.ids.every(id => free(join(live, id + ".draft.txt.lock"))) };
}
const journalPath = (home: string) => join(home, "restore-trash.journal");
/** Names only from this restore's own listing: a journal is never trusted to name a path elsewhere. */
const journalFile = (name: string) => /^[a-zA-Z0-9_-]+(\.jsonl|\.draft\.txt|\.outputs[\\/](?!\.\.?$)[^\\/]+)$/.test(name);
function readJournal(home: string): RestoreJournal | undefined {
  let text: string;
  try { text = readFileSync(journalPath(home), "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
  const journal = JSON.parse(text) as RestoreJournal;
  if (!(journal.phase === "prepare" || journal.phase === "publish" || journal.phase === "cleanup") ||
    !(journal.phase === "prepare" ? journal.stage === "" : /^\.restore-[a-zA-Z0-9]+$/.test(journal.stage)) ||
    !Array.isArray(journal.ids) || !journal.ids.every(id => typeof id === "string" && validRestoreId(id)) ||
    !Array.isArray(journal.files) || !journal.files.every(name => typeof name === "string" && journalFile(name)) ||
    !Array.isArray(journal.folders) || !journal.folders.every(name => typeof name === "string" && /^[a-zA-Z0-9_-]+\.outputs$/.test(name))) {
    throw Error("The restore journal is damaged. Back up both session folders and inspect restore-trash.journal.");
  }
  return journal;
}
const stat = (path: string) => lstatSync(path, { bigint: true, throwIfNoEntry: false });
function directory(path: string) {
  const info = stat(path);
  if (!info) return false;
  if (!info.isDirectory() || info.isSymbolicLink()) throw Error("Unexpected folder or link. Check storage before retrying.");
  return true;
}

/** Only use names from directory listings for paths. Follow links in both directions,
 * including through a retained live session. Never open the recorded working folder. */
function plan(home: string, root: string, holdingRestoreLock = false) {
  const live = join(home, "sessions"), trash = join(home, "trash", "sessions");
  if (!validRestoreId(root) || !directory(join(home, "trash")) || !directory(trash)) throw Error("No such session in Trash.");
  const records = new Map<string, { trashed: boolean; interrupted: boolean; worker: boolean; unavailable: number; checks: number }>();
  const edges = new Map<string, Set<string>>();
  const connect = (a: string, b: string) => {
    if (!edges.has(a)) edges.set(a, new Set());
    edges.get(a)!.add(b);
  };
  let unknown = 0;
  for (const dir of [live, trash]) {
    if (!directory(dir)) continue;
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".jsonl")) continue;
      const id = name.slice(0, -6);
      const path = join(dir, name);
      try {
        const info = stat(path);
        if (!validRestoreId(id) || !info?.isFile()) throw Error();
        const [first, second] = firstLines(path, 2, 16 * 1024 * 1024);
        const start = JSON.parse(first!) as SessionEvent;
        if (start.type !== "session_start" || start.sessionId !== id) throw Error();
        const next = second && JSON.parse(second) as SessionEvent;
        const from = next && next.type === "started_from" ? next : undefined;
        const worker = from?.kind === "brief";
        const parent = worker ? from?.chief : from?.sessionId;
        if (typeof parent === "string" && validRestoreId(parent)) { connect(parent, id); connect(id, parent); }
        else if (from) throw Error();
        records.set(id, { trashed: dir === trash, interrupted: false, worker, unavailable: 0, checks: 0 });
      } catch { unknown++; }
    }
  }
  if (!records.get(root)?.trashed) throw Error("The selected record is missing, damaged or too large to verify. Refresh the inventory.");
  const related = new Set([root]);
  for (const id of related) for (const next of edges.get(id) ?? []) related.add(next);
  const ids = [...related].filter(id => records.get(id)?.trashed).sort();
  const retained = [...related].filter(id => records.get(id)?.trashed === false).sort();
  const missing = [...related].filter(id => !records.has(id)).sort();
  const files: string[] = [], folders: string[] = [], conflicts: string[] = [];
  const fingerprint = createHash("sha256");
  let bytes = 0, outputs = 0, drafts = 0, missingCheckpoints = 0, missingOutputs = 0;
  function file(name: string) {
    const info = stat(join(trash, name));
    if (!info?.isFile() || info.isSymbolicLink() || info.nlink !== 1n) throw Error("An item in Trash is missing, linked or not a file. Nothing moved.");
    fingerprint.update(JSON.stringify([name, String(info.ino), String(info.size), String(info.mtimeNs), String(info.ctimeNs)]));
    bytes += Number(info.size);
    files.push(name);
  }
  const liveNames = directory(live) ? readdirSync(live) : [];
  // Inspect only: even an old lock may belong to a paused process. Never
  // remove a lock, stage or conflicting destination on the user's behalf.
  const locked = !holdingRestoreLock && !!stat(join(home, "restore-trash.lock"));
  const stages = liveNames.filter(name => /^\.restore-[a-z0-9]+$/i.test(name));
  const draftLocks = ids.filter(id => liveNames.includes(id + ".draft.txt.lock"));
  // A journal names an interrupted restore. It can be settled only once every lock it left names a process that is gone.
  const interruptedRestore = holdingRestoreLock ? undefined : restoreStatus(home);
  for (const id of ids) {
    if (liveNames.some(name => name.toLowerCase().startsWith(id.toLowerCase() + "."))) conflicts.push(id);
    const record = records.get(id)!;
    try {
      const events = readContinuationRecord(join(trash, id + ".jsonl"), () => { throw Error(); });
      const proof = evidence(home, trash, id, events);
      record.unavailable = proof.unknown;
      missingCheckpoints += proof.missingCheckpoints;
      missingOutputs += proof.missingOutputs;
      record.interrupted = !lastEnd(events);
      record.checks = events.filter(e => e.type === "check_run").length;
    } catch { unknown++; }
    const draft = id + ".draft.txt", output = id + ".outputs";
    if (stat(join(trash, draft))) { file(draft); drafts++; }
    if (directory(join(trash, output))) {
      folders.push(output);
      for (const name of readdirSync(join(trash, output)).sort()) { file(join(output, name)); outputs++; }
    }
  }
  // Publish records last: a reader must never see a record before its evidence.
  for (const id of ids) file(id + ".jsonl");
  const summary = { ids, retained, missing, conflicts, bytes, outputs, drafts, unknown,
    locked, stages, draftLocks, missingCheckpoints, missingOutputs, interruptedRestore,
    blocked: !!(locked || interruptedRestore || unknown || missing.length || conflicts.length || ids.length > 256),
    unavailable: ids.reduce((n, id) => n + records.get(id)!.unavailable, 0),
    checks: ids.reduce((n, id) => n + records.get(id)!.checks, 0),
    interrupted: ids.filter(id => records.get(id)!.interrupted).length,
    workers: ids.filter(id => records.get(id)!.worker).length };
  const revision = fingerprint.update(JSON.stringify([summary, folders])).digest("hex");
  return { live, trash, folders, files, preview: { ...summary, revision } };
}

export type RestorePreview = ReturnType<typeof plan>["preview"];

/** Large tool outputs must not require two full buffers in memory. */
function digest(path: string) {
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(64 * 1024);
  const fd = openSync(path, "r");
  try {
    for (;;) {
      const length = readSync(fd, buffer, 0, buffer.length, null);
      if (!length) return hash.digest("hex");
      hash.update(buffer.subarray(0, length));
    }
  } finally { closeSync(fd); }
}

/** Publish independent copies exclusively. A stopped process can leave duplicates,
 * but a live writer can never modify an original via a link back into Trash. */
function restore(home: string, root: string, revision: string, publish: typeof linkSync) {
  // Checked under the restore lock: an unsettled restore's journal must never be overwritten (#104).
  if (journalPending(home)) throw Error("An earlier restore stopped part way. Settle it in Storage before restoring again.");
  // Written before the slow checks and before any draft lock, so a stop at any point leaves a journal.
  const write = (journal: RestoreJournal) => replaceFile(journalPath(home), JSON.stringify(journal));
  write({ phase: "prepare", stage: "", ids: [], files: [], folders: [] });
  try { return prepared(); }
  catch (error) {
    if (!(error instanceof Unsettled)) rmSync(journalPath(home), { force: true });
    throw error;
  }
  function prepared(): { restored: number; remaining: number } {
  const { live, trash, folders, files, preview } = plan(home, root, true);
  if (preview.revision !== revision) throw Error("The selection changed. Preview again before restoring.");
  if (preview.blocked) throw Error("Resolve conflicts or unreadable records and preview again. Nothing moved.");
  write({ phase: "prepare", stage: "", ids: preview.ids, files: [], folders: [] });

  function commit() {
    // The journal names the stage before it exists, so a stop between the two leaves nothing unnamed.
    const stage = join(live, ".restore-" + randomBytes(6).toString("hex"));
    const journal: RestoreJournal = { phase: "publish", stage: basename(stage), ids: preview.ids, files, folders };
    write(journal);
    mkdirSync(stage);
    const result = settle(stage, journal);
    rmSync(journalPath(home), { force: true });
    return result;
  }
  function settle(stage: string, journal: RestoreJournal) {
    const copies = new Map<string, string>();
    const created: string[] = [], linked: string[] = [];
    let remaining = 0;
    function unchanged(name: string) {
      const copy = copies.get(name)!;
      const a = stat(copy), b = stat(join(live, name)), original = join(trash, name);
      return a?.isFile() && b?.isFile() && a.ino !== 0n && a.dev === b.dev && a.ino === b.ino &&
        stat(original)?.isFile() && digest(copy) === digest(original);
    }
    try {
      for (const name of files) {
        const copy = join(stage, String(copies.size));
        copyFileSync(join(trash, name), copy, constants.COPYFILE_EXCL);
        copies.set(name, copy);
      }
      for (const name of folders) { mkdirSync(join(live, name)); created.push(name); }
      for (const name of files) {
        publish(copies.get(name)!, join(live, name));
        linked.push(name);
      }
      if (!files.every(unchanged)) throw Error();
    } catch {
      let partial = false;
      for (const name of linked.reverse()) {
        try { if (unchanged(name)) unlinkSync(join(live, name)); else partial = true; } catch { partial = true; }
      }
      for (const name of created) { try { rmdirSync(join(live, name)); } catch { partial = true; } }
      if (partial) throw new Unsettled("Some live copies remain. Originals remain in Trash. Settle the interrupted restore in Storage, then preview again.");
      throw Error(partial ? "Some live copies remain. Originals remain in Trash. Preserve the conflicting live files elsewhere, then preview again." : "Nothing moved. Check free space, permissions and hard link support, then preview again.");
    } finally {
      for (const path of copies.values()) { try { unlinkSync(path); } catch { remaining++; } }
      try { rmdirSync(stage); } catch { remaining++; }
    }
    // All live copies exist. A cleanup error must not cause a second publication.
    try { write({ ...journal, phase: "cleanup" }); }
    catch { throw new Unsettled("Every copy was placed, but the restore could not record it. Settle the interrupted restore in Storage."); }
    for (const name of files) {
      try {
        const source = join(trash, name), destination = join(live, name);
        if (stat(source)?.isFile() && stat(destination)?.isFile() && digest(source) === digest(destination)) unlinkSync(source);
        else remaining++;
      } catch { remaining++; }
    }
    for (const name of folders) { try { rmdirSync(join(trash, name)); } catch { remaining++; } }
    return { restored: preview.ids.length, remaining };
  }
  function lock(i: number): ReturnType<typeof commit> {
    const id = preview.ids[i];
    return id ? withFileLock(join(live, id + ".draft.txt"), () => lock(i + 1)) : commit();
  }
  return lock(0);
  }
}

export function trashRecovery(home: string, id: string, revision?: string, publish = linkSync) {
  try {
    if (revision === undefined) return { preview: plan(home, id).preview };
    return withFileLock(join(home, "restore-trash"), () => restore(home, id, revision, publish));
  } catch (error) {
    return { problem: error instanceof Error && !("code" in error) ? error.message : "Could not verify storage. Check access and refresh before retrying." };
  }
}

/** One file of an interrupted restore, as it is found: its original in Trash, and the copy in sessions. */
export type RestoreFileState = {
  phase: "publish" | "cleanup";
  /** Whether the original is still in Trash. */
  inTrash: boolean;
  /** The copy in sessions: absent, byte-for-byte the Trash original (`same`), or anything else (`different`; or no original to compare). */
  live: "absent" | "same" | "different";
};
/** `undo`: remove the copy from sessions. `finish`: remove the original from Trash. `keep`: touch neither. */
export type RestoreFileAction = "undo" | "finish" | "keep";

/**
 * What to do with one file of an interrupted restore. Its answer must never lose the only copy of a file,
 * and must never remove a copy that differs from the original (someone may have written to it since).
 */
export function settleFile(state: RestoreFileState): RestoreFileAction {
  // Only a copy identical to its original, with that original still in Trash, may lose either side.
  if (state.live !== "same" || !state.inTrash) return "keep";
  // Publishing had not finished, so every original is still in Trash: undoing returns to before the
  // restore, which a fresh preview can then retry whole. Finishing here would leave half a chain restored.
  // Cleanup had begun, so some originals may already be gone: only going forward keeps the chain whole.
  return state.phase === "publish" ? "undo" : "finish";
}

/** Move a lock its owner left aside, only while it still names a process that is gone. */
function takeOver(lock: string) {
  if (!stat(lock)) return;
  if (!lockOwnerGone(lock)) throw Error("A restore or draft is still in use. Wait for it to finish, then check again.");
  const aside = lock + ".stale-" + randomBytes(4).toString("hex");
  try { renameSync(lock, aside); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
  if (!lockOwnerGone(aside)) {
    // Another process took the lock between the check and the move: give it back, never replacing a newer one.
    try { linkSync(aside, lock); }
    catch {
      // Never delete a live owner's lock: leave it where it is and say so.
      throw Error(`A restore or draft is still in use, and its lock was left at ${basename(aside)}. Close other Quartermaster windows, then rename it back to ${basename(lock)}.`);
    }
    rmSync(aside, { force: true });
    throw Error("A restore or draft is still in use. Wait for it to finish, then check again.");
  }
  rmSync(aside, { force: true });
}

/**
 * Settle a restore that stopped part way (#104), after its process is provably gone. Each file is
 * compared byte for byte with its original before anything is removed, and nothing is overwritten.
 */
export function recoverRestore(home: string) {
  try {
    const live = join(home, "sessions"), trash = join(home, "trash", "sessions");
    const found = readJournal(home);
    if (!found) throw Error("No interrupted restore was found. Preview again.");
    // A restored copy may already be open again: never settle under a running session.
    if (found.ids.some(id => runningAt(join(live, id + ".running")) !== undefined)) throw Error("A session from this restore is running. End it, then check again.");
    takeOver(join(home, "restore-trash.lock"));
    for (const id of found.ids) takeOver(join(live, id + ".draft.txt.lock"));
    return withFileLock(join(home, "restore-trash"), () => {
      const journal = readJournal(home);
      if (!journal || JSON.stringify(journal) !== JSON.stringify(found)) throw Error("The restore journal changed. Check again.");
      if (journal.ids.some(id => runningAt(join(live, id + ".running")) !== undefined)) throw Error("A session from this restore is running. End it, then check again.");
      const hold = (i: number): { phase: RestoreJournal["phase"]; undone: number; finished: number; kept: number } => {
        const id = journal.ids[i];
        return id ? withFileLock(join(live, id + ".draft.txt"), () => hold(i + 1)) : settleAll(journal);
      };
      return hold(0);
    });
  } catch (error) {
    return { problem: error instanceof Error && !("code" in error) ? error.message : "Could not verify storage. Check access and check again." };
  }

  function settleAll(journal: RestoreJournal) {
    const live = join(home, "sessions"), trash = join(home, "trash", "sessions");
    let undone = 0, finished = 0, kept = 0;
    // Undo in the reverse of publication: records first, so no record is seen without its evidence.
    const order = journal.phase === "publish" ? [...journal.files].reverse() : journal.files;
    for (const name of order) {
      const original = join(trash, name), copy = join(live, name);
      const a = stat(original), b = stat(copy);
      if ((a && !a.isFile()) || (b && !b.isFile())) { kept++; continue; }
      const state = {
        phase: journal.phase, inTrash: !!a,
        live: (!b ? "absent" : a && digest(original) === digest(copy) ? "same" : "different") as RestoreFileState["live"],
      };
      const action = journal.phase === "prepare" ? "keep" : settleFile(state as RestoreFileState);
      // Remove only the very file that was compared: unchanged since its digest was taken.
      // A session resumed during settling never takes the restore lock: check it again at the last moment.
      const id = name.split(/[./\\]/)[0]!;
      const still = (path: string, before: typeof a) => { const now = stat(path); return !!now && !!before && now.ino === before.ino && now.size === before.size && now.mtimeNs === before.mtimeNs && runningAt(join(live, id + ".running")) === undefined; };
      if (action === "undo" && state.live === "same" && state.inTrash) { if (still(copy, b)) { unlinkSync(copy); undone++; } else kept++; }
      else if (action === "finish" && state.live === "same" && state.inTrash) { if (still(original, a)) { unlinkSync(original); finished++; } else kept++; }
      // Left for review: a copy that differs from its original, or a file found in neither place.
      // A copy whose original is already gone from Trash was finished before the stop.
      else if ((state.live === "different" && state.inTrash) || (state.live === "absent" && !state.inTrash)) kept++;
    }
    for (const name of journal.folders) {
      const folder = journal.phase === "cleanup" ? join(trash, name) : join(live, name);
      try { if (stat(folder)?.isDirectory()) rmdirSync(folder); } catch { kept++; }
    }
    // The stage holds only this restore's own numbered copies.
    const stage = join(live, journal.stage);
    if (journal.stage && directory(stage)) {
      for (const name of readdirSync(stage)) {
        if (/^\d+$/.test(name) && stat(join(stage, name))?.isFile()) unlinkSync(join(stage, name)); else kept++;
      }
      try { rmdirSync(stage); } catch { kept++; }
    }
    rmSync(journalPath(home), { force: true });
    return { phase: journal.phase, undone, finished, kept };
  }
}
