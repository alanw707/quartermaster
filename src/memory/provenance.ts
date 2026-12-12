import { readFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { sha256 } from "../requests.ts";
import type { Memory, MemoryConflict } from "./files.ts";

/**
 * A memory's provenance and its flags (milestone thirteen, tickets 01 and 02):
 * where it came from, whether the developer approved it, when it was last
 * verified, and whether it may be stale or is in conflict. Everything here is
 * pure but `hashFiles`, which reads the files a memory is about.
 *
 * Stale: last verified (or, failing that, approved or created) more than
 * `STALE_DAYS` days ago, or about a file whose hash is no longer the one
 * recorded (changed or gone). In conflict: a `conflict` the developer accepted
 * from a retrospective, on this memory or on another naming this one. Nothing
 * is changed or removed because of a flag: the developer verifies, edits,
 * supersedes or retires the memory.
 */

/** A memory last verified longer ago than this is flagged stale. */
export const STALE_DAYS = 30;

/** What the flags are worked out from: a memory file, or an indexed memory. */
export type Provenanced = Pick<Memory, "id" | "path" | "layer" | "source" | "files"> &
  Partial<Pick<Memory, "created" | "approved" | "verified" | "conflict" | "retired" | "supersededBy">>;

export type StaleReason =
  /** Last verified (or approved, or created) on `since`, `days` days ago. */
  | { kind: "age"; since: string; days: number }
  /** A file it is about changed (`now` its hash) or is gone (`now` null) since `was`. */
  | { kind: "file"; file: string; was: string; now: string | null };

export type StaleMemory = { id: string; path: string; reasons: StaleReason[] };

/** A conflict as a memory's flag: its own, or another memory's that names it (`from`). */
export type ConflictFlag = MemoryConflict & { from?: string };

export type MemoryFlags = {
  unapproved: boolean;
  stale: StaleReason[];
  conflicts: ConflictFlag[];
};

/** The folder a memory's relative file paths are relative to: the project's for a project memory (`<project>/.quartermaster/memory/x.md`), the home for the user's. */
export function filesRoot(memory: Pick<Memory, "path" | "layer">): string {
  const folder = dirname(dirname(memory.path));
  return memory.layer === "project" ? dirname(folder) : folder;
}

/** The absolute path of each file a memory is about, with its recorded hash. */
export function memoryFiles(memory: Pick<Memory, "path" | "layer" | "files">): { path: string; absolute: string; hash?: string }[] {
  const root = filesRoot(memory);
  return memory.files.map((file) => ({ ...file, absolute: isAbsolute(file.path) ? resolve(file.path) : resolve(root, file.path) }));
}

/** The key a file's hash is looked up by: its absolute path, as Windows compares paths. */
export const fileKey = (absolute: string) => (process.platform === "win32" ? resolve(absolute).toLowerCase() : resolve(absolute));

const DAY = 24 * 60 * 60 * 1000;

/** Whole days from `date` (`YYYY-MM-DD`, local) to `now`. */
function daysSince(date: string, now: Date): number {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const then = new Date(y, m - 1, d).getTime();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return Math.round((today - then) / DAY);
}

/** Why one memory may be stale; empty when it is not. `fileHashes` maps `fileKey(path)` to the file's hash now, null when it is gone. */
export function staleReasons(memory: Provenanced, fileHashes: ReadonlyMap<string, string | null>, now: Date, staleDays = STALE_DAYS): StaleReason[] {
  const reasons: StaleReason[] = [];
  const since = memory.verified ?? memory.approved ?? memory.created;
  if (since) {
    const days = daysSince(since, now);
    if (days > staleDays) reasons.push({ kind: "age", since, days });
  }
  for (const file of memoryFiles(memory)) {
    if (!file.hash) continue;
    const current = fileHashes.get(fileKey(file.absolute));
    if (current === undefined) continue;
    if (current !== file.hash) reasons.push({ kind: "file", file: file.path, was: file.hash, now: current });
  }
  return reasons;
}

/**
 * The memories that may be stale, in the order given: those last verified
 * more than 30 days before `now`, or about a file changed or gone since.
 * Superseded and retired memories are left out: they are no longer recalled.
 */
export function staleMemories(memories: readonly Provenanced[], fileHashes: ReadonlyMap<string, string | null>, now: Date, staleDays = STALE_DAYS): StaleMemory[] {
  return memories.flatMap((memory) => {
    if (memory.supersededBy || memory.retired) return [];
    const reasons = staleReasons(memory, fileHashes, now, staleDays);
    return reasons.length > 0 ? [{ id: memory.id, path: memory.path, reasons }] : [];
  });
}

/** Each memory's flags, by its path: unapproved, stale, and the conflicts on it or naming it. */
export function memoryFlags(
  memories: readonly Provenanced[],
  fileHashes: ReadonlyMap<string, string | null>,
  now: Date,
  sources: readonly Pick<Provenanced, "id" | "path" | "conflict" | "supersededBy" | "retired">[] = memories,
): Map<string, MemoryFlags> {
  const flags = new Map<string, MemoryFlags>();
  for (const memory of memories) {
    flags.set(memory.path, {
      unapproved: !memory.approved,
      stale: memory.supersededBy || memory.retired ? [] : staleReasons(memory, fileHashes, now),
      conflicts: memory.conflict ? [memory.conflict] : [],
    });
  }
  // A conflict with another memory flags that one too: the developer decides which holds.
  for (const memory of sources) {
    if (!memory.conflict?.with || memory.supersededBy || memory.retired) continue;
    for (const other of memories) {
      if (other.id !== memory.conflict.with || other.path === memory.path) continue;
      flags.get(other.path)!.conflicts.push({ ...memory.conflict, with: memory.id, from: memory.id });
    }
  }
  return flags;
}

/** The words a memory is marked with in `{{memory}}` and a recall note: "unapproved", "may be stale", "in conflict". */
export function marksOf(flags: MemoryFlags | undefined): string[] {
  if (!flags) return [];
  return [...(flags.unapproved ? ["unapproved"] : []), ...(flags.stale.length > 0 ? ["may be stale"] : []), ...(flags.conflicts.length > 0 ? ["in conflict"] : [])];
}

/** The hash of each file the memories are about, by `fileKey`; null for a file that cannot be read. */
export function hashFiles(memories: readonly Pick<Memory, "path" | "layer" | "files">[]): Map<string, string | null> {
  const hashes = new Map<string, string | null>();
  for (const memory of memories) {
    for (const file of memoryFiles(memory)) {
      const key = fileKey(file.absolute);
      if (hashes.has(key)) continue;
      try {
        hashes.set(key, sha256(readFileSync(file.absolute)));
      } catch {
        hashes.set(key, null);
      }
    }
  }
  return hashes;
}

/** A memory's files with their hashes now (null-hashed ones left without), for a verification. */
export function rehashed(memory: Pick<Memory, "path" | "layer" | "files">): { path: string; hash?: string }[] {
  const hashes = hashFiles([memory]);
  return memoryFiles(memory).map(({ path, absolute }) => {
    const hash = hashes.get(fileKey(absolute));
    return hash ? { path, hash } : { path };
  });
}
