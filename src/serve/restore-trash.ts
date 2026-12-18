import { evidence } from "./storage-evidence.ts";
import { createHash } from "node:crypto";
import { closeSync, constants, copyFileSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readSync, rmdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { withFileLock } from "../file-update.ts";
import { firstLines, lastEnd, readContinuationRecord, type SessionEvent } from "../record.ts";

export const validRestoreId = (name: string) => /^[a-zA-Z0-9_-]+$/.test(name);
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
    locked, stages, draftLocks, missingCheckpoints, missingOutputs,
    blocked: !!(locked || unknown || missing.length || conflicts.length || ids.length > 256),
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
  const { live, trash, folders, files, preview } = plan(home, root, true);
  if (preview.revision !== revision) throw Error("The selection changed. Preview again before restoring.");
  if (preview.blocked) throw Error("Resolve conflicts or unreadable records and preview again. Nothing moved.");

  function commit() {
    const stage = mkdtempSync(join(live, ".restore-"));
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
      throw Error(partial ? "Some live copies remain. Originals remain in Trash. Preserve the conflicting live files elsewhere, then preview again." : "Nothing moved. Check free space, permissions and hard link support, then preview again.");
    } finally {
      for (const path of copies.values()) { try { unlinkSync(path); } catch { remaining++; } }
      try { rmdirSync(stage); } catch { remaining++; }
    }
    // All live copies exist. A cleanup error must not cause a second publication.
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

export function trashRecovery(home: string, id: string, revision?: string, publish = linkSync) {
  try {
    if (revision === undefined) return { preview: plan(home, id).preview };
    return withFileLock(join(home, "restore-trash"), () => restore(home, id, revision, publish));
  } catch (error) {
    return { problem: error instanceof Error && !("code" in error) ? error.message : "Could not verify storage. Check access and refresh before retrying." };
  }
}
