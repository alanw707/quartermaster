import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { replaceFile } from "../file-update.ts";
import { checkpointsDir } from "../paths.ts";

/**
 * The checkpoint store (milestone eight, ADR-0021): every file content a
 * session's changes need to be undone, kept once per content by its SHA-256,
 * outside the project and away from git, at
 * `<home>/checkpoints/<project id>/blobs/<sha256>`.
 *
 * A blob is written before the change it belongs to is made, so a crash never
 * leaves a recorded change without its content. Binary files (a NUL in the
 * first 8 KB) and files over 10 MB are not stored: their events say `stored: false`.
 */

/** Past this size a file is not stored. */
export const MAX_STORED_BYTES = 10 * 1024 * 1024;
/** How much of a file is looked at for a NUL, which marks it binary. */
const BINARY_PROBE = 8 * 1024;

/** The SHA-256 of bytes, or of a string's UTF-8, in hex. */
export function sha256(content: Uint8Array | string): string {
  return createHash("sha256").update(content).digest("hex");
}

/** Whether the store keeps this content: text (no NUL in its first 8 KB) of at most 10 MB. */
export function storable(bytes: Uint8Array): boolean {
  if (bytes.length > MAX_STORED_BYTES) return false;
  return !bytes.subarray(0, BINARY_PROBE).includes(0);
}

/**
 * The project a folder belongs to, as the store names it: the SHA-256 of the
 * main worktree's path when the folder is in a git repository (`mainWorktree`,
 * so every worktree and subfolder of one repository shares a store), otherwise
 * of the folder's real path. Lower-cased on Windows, whose paths ignore case.
 */
export function projectId(cwd: string, mainWorktree?: string): string {
  let path = resolve(mainWorktree ?? cwd);
  try {
    path = realpathSync.native(path);
  } catch {
    // A folder that cannot be resolved is named as given.
  }
  return sha256(process.platform === "win32" ? path.toLowerCase() : path);
}

/** A content and whether the store kept it. */
export type Kept = { sha256: string; stored: boolean };

export class CheckpointStore {
  /** The folder the blobs are in. */
  readonly blobs: string;

  constructor(readonly project: string) {
    this.blobs = join(checkpointsDir(), project, "blobs");
  }

  /** The store of the project `cwd` belongs to (see `projectId`). */
  static forFolder(cwd: string, mainWorktree?: string): CheckpointStore {
    return new CheckpointStore(projectId(cwd, mainWorktree));
  }

  private pathOf(hash: string): string {
    if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error(`not a SHA-256: ${hash}`);
    return join(this.blobs, hash);
  }

  /** Store `bytes`, written once and atomically; returns their SHA-256. Throws for content the store does not keep (see `storable`). */
  put(bytes: Uint8Array | string): string {
    const content = typeof bytes === "string" ? Buffer.from(bytes, "utf8") : bytes;
    if (!storable(content)) throw new Error("binary files and files over 10 MB are not stored");
    const hash = sha256(content);
    const path = this.pathOf(hash);
    if (!existsSync(path)) {
      mkdirSync(this.blobs, { recursive: true });
      replaceFile(path, content);
    }
    return hash;
  }

  /** A stored content, or undefined when it is not in the store. */
  get(hash: string): Buffer | undefined {
    try {
      return readFileSync(this.pathOf(hash));
    } catch {
      return undefined;
    }
  }

  has(hash: string): boolean {
    return existsSync(this.pathOf(hash));
  }

  /** `bytes` hashed, and stored when the store keeps such content. */
  keep(bytes: Uint8Array): Kept {
    if (!storable(bytes)) return { sha256: sha256(bytes), stored: false };
    return { sha256: this.put(bytes), stored: true };
  }
}
