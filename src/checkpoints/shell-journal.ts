import { lstatSync, type BigIntStats } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { SessionEvent } from "../record.ts";
import type { FileChange } from "./change.ts";
import type { ShellScan, Snapshot, Listed } from "./shell-scan.ts";
import { sha256, type CheckpointStore } from "./store.ts";

// Keep the record small even in a large checkout. The index normally stays
// unchanged between commands. Never send these snapshots to the provider.
export type ShellCheckpoint = { manifest: string | null; sizes?: string };
export type ShellReview = { turn: number; toolCallId: string; note: string; files: FileChange[] };

export function shellJournal(cwd: string, store: CheckpointStore, append: (id: string, checkpoint: ShellCheckpoint) => void) {
  let cache: { sizes: Map<string, number>; hash: string } | undefined;
  return (id: string, snapshot?: Snapshot) => {
    let checkpoint: ShellCheckpoint = { manifest: null };
    if (snapshot?.head && snapshot.branch && snapshot.complete) {
      try {
        const { sizes, files, head, branch } = snapshot;
        if (sizes && (cache?.sizes !== sizes || !store.has(cache.hash))) {
          cache = { sizes, hash: store.put(JSON.stringify([...sizes])) };
        }
        const manifest = store.put(JSON.stringify({ cwd, head, branch, files: [...files] }));
        checkpoint = { manifest, ...(sizes && cache ? { sizes: cache.hash } : {}) };
      } catch {
        // A snapshot larger than the store allows must not stop the command.
      }
    }
    append(id, checkpoint);
  };
}

function load(store: CheckpointStore, hash: unknown) {
  if (typeof hash !== "string") throw Error();
  const bytes = store.get(hash);
  if (!bytes || sha256(bytes) !== hash) throw Error();
  return JSON.parse(bytes.toString("utf8"));
}

// No untrusted path from an old manifest can lead the scan outside this
// checkout, including through a directory replaced with a junction.
export function regularPath(cwd: string, path: string): boolean {
  return regularStat(cwd, path) !== false;
}

/**
 * `regularPath`, and the file's own lstat (undefined when it is not there) for a
 * caller that would stat it anyway. `folders`: the verdict on each folder already
 * looked at, shared by the paths of one scan, so a folder is checked once per scan
 * rather than once per file in it. Never kept across scans: a folder may be
 * replaced by a junction between them.
 */
export function regularStat(cwd: string, path: string, folders?: Map<string, boolean>): BigIntStats | undefined | false {
  if (typeof path !== "string" || isAbsolute(path) || path.includes("\0")) return false;
  const parts = path.split(/[\\/]/);
  for (const part of parts) {
    if (!part || part === "." || part === ".." || (process.platform === "win32" && part.includes(":"))) return false;
  }
  let full = cwd;
  for (let i = 0; i < parts.length; i++) {
    full = join(full, parts[i]!);
    const last = i === parts.length - 1;
    if (!last && folders) {
      const known = folders.get(full);
      if (known === false) return false;
      if (known) continue;
    }
    try {
      const stat = lstatSync(full, { throwIfNoEntry: false, bigint: true });
      if (stat?.isSymbolicLink()) {
        if (!last) folders?.set(full, false);
        return false;
      }
      if (last) return stat;
      // A folder that is not there yet is no link either; only one that is there is remembered.
      if (stat) folders?.set(full, true);
    } catch {
      return false;
    }
  }
  return undefined;
}

export function reviewInterruptedShell(events: readonly SessionEvent[], id: string, turn: number, cwd: string,
  store: CheckpointStore, scan?: ShellScan): ShellReview | undefined {
  const start = events.findLastIndex(e => e.type === "tool_call" && e.toolCallId === id);
  if (start < 0) return;
  const tail = events.slice(start + 1);
  const checkpoint = tail.find(e => e.type === "shell_checkpoint" && e.toolCallId === id);
  if (!checkpoint || tail.some(e => e.type === "shell_review" && e.toolCallId === id)) return;
  const result = (note: string, files: FileChange[] = []): ShellReview => ({ turn, toolCallId: id, note, files });
  try {
    const before = load(store, checkpoint.manifest);
    if (!scan || before.cwd !== cwd || !before.head || !before.branch) throw Error();
    const now = scan.snapshot();
    if (!now?.complete) throw Error();
    if (now.head !== before.head || now.branch !== before.branch) {
      return result("The Git branch or commit changed. Check the working tree manually.");
    }
    const files = new Map<string, Listed>(before.files);
    if (!Array.isArray(before.files) || files.size !== before.files.length) throw Error();
    for (const [path, file] of files) {
      if (!regularPath(cwd, path) || (file !== null && (typeof file.stored !== "boolean" ||
        typeof file.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(file.sha256)))) throw Error();
    }
    const sizes = checkpoint.sizes === undefined ? undefined : new Map<string, number>(load(store, checkpoint.sizes));
    const recorded = new Set(tail.filter(e => e.type === "file_changed" && e.toolCallId === id).map(e => e.path));
    const changes = scan.changes({ head: before.head, files, sizes }, now).filter(c => !recorded.has(c.path));
    if (!changes.length) return;
    return result("These differences may include your own edits after the interruption. Review them manually. Restore excludes them.", changes);
  } catch {
    return result("A complete shell checkpoint was unavailable. Check the working tree manually.");
  }
}

export function shellReviews(events: readonly SessionEvent[]): ShellReview[] {
  return events.filter(e => e.type === "shell_review" && Array.isArray(e.files)).map(e => ({
    turn: Number(e.turn), toolCallId: String(e.toolCallId), note: String(e.note), files: e.files as FileChange[],
  }));
}
