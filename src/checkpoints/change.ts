import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { replaceFile } from "../file-update.ts";
import { sha256, type CheckpointStore } from "./store.ts";
import type { SeenFiles } from "./seen.ts";

/**
 * One change a session made to a file (milestone eight): its path relative to
 * the session's folder, its content's SHA-256 before and after (null: no
 * file), the tool that made it, and whether both contents are in the store.
 * `write` and `edit` carry it in their result's `details.change`; the runner
 * records it as `file_changed`, with the call's id, before the call's `tool_result`.
 * `worker`: a Worker's change the developer accepted into its chief's folder (milestone ten, ticket 06).
 * `job`: written by a background job (milestone seven) after its shell call
 * returned, found by the scan of a later call or of the session's end.
 * `rename`: one file of a rename (milestone eleven, ticket 04), carried in its result's `details.changes`, one per file.
 */
export type FileChange = {
  path: string;
  before: string | null;
  after: string | null;
  by: "write" | "edit" | "shell" | "job" | "worker" | "rename";
  stored: boolean;
  /** When set, a null before hash means unknown, never a new file. */
  beforeUnavailable?: "ignored" | "checkout";
};

export function unavailableReason(reason: NonNullable<FileChange["beforeUnavailable"]>): string {
  return reason === "ignored"
    ? "Git ignored this path before the command. Review it manually."
    : "Git could not verify the original file bytes. Check for mixed line endings or checkout filters.";
}

/** What the file tools are given to checkpoint their changes (`ToolContext.checkpoints`). */
export type SessionFiles = {
  store: CheckpointStore;
  /** The stale-file guard's memory (ticket 03): without it, nothing is checked. */
  seen?: SeenFiles;
};

/**
 * Replace the file at `full` with `content`, checkpointed: the content it had
 * (`before`, null when there was no file) and the new content are stored
 * first, so a crash after the write never leaves a change whose contents are
 * lost; then the file is replaced atomically. Without a store the change is
 * still made and described, with `stored: false`.
 */
export function changeFile(files: SessionFiles | undefined, full: string, shown: string, before: Buffer | null, content: string, by: FileChange["by"]): FileChange {
  const after = Buffer.from(content, "utf8");
  const kept = files
    ? { before: before === null ? null : files.store.keep(before), after: files.store.keep(after) }
    : { before: before === null ? null : { sha256: sha256(before), stored: false }, after: { sha256: sha256(after), stored: false } };
  mkdirSync(dirname(full), { recursive: true });
  replaceFile(full, after, 0o666);
  // The session has now seen the file as it wrote it.
  files?.seen?.set(full, kept.after.sha256);
  return {
    path: shown,
    before: kept.before?.sha256 ?? null,
    after: kept.after.sha256,
    by,
    stored: (kept.before?.stored ?? true) && kept.after.stored,
  };
}
