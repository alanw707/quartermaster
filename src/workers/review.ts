import { join } from "node:path";
import { sha256 } from "../checkpoints/store.ts";
import { tryFileLock } from "../file-update.ts";
import { sessionsDir } from "../paths.ts";
import type { WorkerFile } from "./combined.ts";

// workerFiles returns sorted paths. Hash raw bytes so an empty file and a deletion differ.
export function revisionOf(files: WorkerFile[]): string {
  return sha256(JSON.stringify(files.map(({ path, base, theirs }) => [path, base && sha256(base), theirs && sha256(theirs)])));
}

export class WorkerBusy extends Error {}

export function withWorkerClaim<T>(workerId: string, work: () => Promise<T>): Promise<T> {
  const path = join(sessionsDir(), `${sha256(workerId)}.worker`);
  return tryFileLock(path, new WorkerBusy(`Worker ${workerId} is being reviewed or changed. Try again when it finishes.`), work);
}
