import { readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { readRecord, type SessionEvent } from "../record.ts";
import { sessionsDir, sessionsTrashDir } from "../paths.ts";
import { sessionStore } from "./session-store.ts";

/**
 * Removing the checkpoint blobs no record refers to (milestone eight, ticket
 * 09; ADR-0021): blobs are kept while any session record names them, and
 * `qm delete` removes the rest of the deleted session's project.
 *
 * A blob is referenced when a record's `file_changed` (before or after),
 * `workspace` (a dirty file's sha256) or `restored` (a file's before or after)
 * names it. Records in the trash count as still referring: a trashed session
 * must come back whole (ADR-0019).
 *
 * A blob written in the last `graceMs` is never removed: a running session
 * stores a change's contents before it records the change, and a shell scan
 * stores the dirty files' contents before it knows whether any changed, so a
 * fresh blob may belong to an event not written yet.
 */

/** How long a new blob is left alone, whatever the records say. */
export const BLOB_GRACE_MS = 60 * 60 * 1000;

const SHA256 = /^[0-9a-f]{64}$/;

/** The blobs one record names. Pure. */
export function blobReferences(events: readonly SessionEvent[]): Set<string> {
  const names = new Set<string>();
  const add = (value: unknown) => {
    if (typeof value === "string" && SHA256.test(value)) names.add(value);
  };
  for (const event of events) {
    if (event.type === "file_changed") {
      add(event.before);
      add(event.after);
    } else if (event.type === "workspace" && Array.isArray(event.dirty)) {
      for (const file of event.dirty as { sha256?: unknown }[]) add(file?.sha256);
    } else if (event.type === "restored" && Array.isArray(event.files)) {
      for (const file of event.files as { before?: unknown; after?: unknown }[]) {
        add(file?.before);
        add(file?.after);
      }
    }
  }
  return names;
}

export type GcOptions = {
  /** Blobs younger than this are kept (default `BLOB_GRACE_MS`). */
  graceMs?: number;
  /** The time now, for the grace period (default `Date.now()`). */
  now?: number;
};

const blobsOf = (qmHome: string, projectId: string) => join(qmHome, "checkpoints", projectId, "blobs");

/**
 * The blobs in `<qmHome>/checkpoints/<projectId>/blobs/` that none of the
 * records at `recordPaths` names, and that are older than the grace period.
 * A record that cannot be read gives an empty answer: what it names is
 * unknown, so nothing is safe to remove.
 */
export function unreferencedBlobs(qmHome: string, projectId: string, recordPaths: readonly string[], options: GcOptions = {}): string[] {
  const folder = blobsOf(qmHome, projectId);
  let names: string[];
  try {
    names = readdirSync(folder).filter((name) => SHA256.test(name));
  } catch {
    return [];
  }
  if (names.length === 0) return [];
  const referenced = new Set<string>();
  for (const path of recordPaths) {
    let events: SessionEvent[];
    try {
      events = readRecord(path, () => {});
    } catch {
      return [];
    }
    for (const name of blobReferences(events)) referenced.add(name);
  }
  const graceMs = options.graceMs ?? BLOB_GRACE_MS;
  const now = options.now ?? Date.now();
  return names.filter((name) => {
    if (referenced.has(name)) return false;
    try {
      return now - statSync(join(folder, name)).mtimeMs >= graceMs;
    } catch {
      return false;
    }
  });
}

/** Remove the blobs `unreferencedBlobs` names; returns those removed. */
export function removeUnreferencedBlobs(qmHome: string, projectId: string, recordPaths: readonly string[], options: GcOptions = {}): string[] {
  const folder = blobsOf(qmHome, projectId);
  const removed: string[] = [];
  for (const name of unreferencedBlobs(qmHome, projectId, recordPaths, options)) {
    try {
      rmSync(join(folder, name));
      removed.push(name);
    } catch {
      // In use, or gone already: left for the next delete.
    }
  }
  return removed;
}

/** Every record file, live and trashed. */
export function allRecordPaths(): string[] {
  const list = (folder: string) => {
    try {
      return readdirSync(folder)
        .filter((name) => name.endsWith(".jsonl"))
        .map((name) => join(folder, name));
    } catch {
      return [];
    }
  };
  return [...list(sessionsDir()), ...list(sessionsTrashDir())];
}

/**
 * After `qm delete` moved a record to the trash: remove the unreferenced blobs
 * of that session's project, every record (the trash's included) counting.
 * Never throws: the delete has happened, and a blob left behind costs only space.
 */
export function collectAfterDelete(qmHome: string, trashedRecord: string, options: GcOptions = {}): string[] {
  try {
    const events = readRecord(trashedRecord, () => {});
    const cwd = events.find((event) => event.type === "session_start")?.cwd;
    if (typeof cwd !== "string") return [];
    return removeUnreferencedBlobs(qmHome, sessionStore(events, cwd).project, allRecordPaths(), options);
  } catch {
    return [];
  }
}
