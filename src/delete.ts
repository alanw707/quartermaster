import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { withFileLock } from "./file-update.ts";
import { collectAfterDelete } from "./checkpoints/gc.ts";
import { qmHome, sessionsDir, sessionsTrashDir } from "./paths.ts";
import { outputsDir } from "./context/output-store.ts";
import { findRecord, ReprintError } from "./reprint.ts";
import { discardIndex } from "./session-index.ts";
import { forgetHistory } from "./sessions.ts";
import { runningIn } from "./running-mark.ts";

/**
 * Deleting a session: the core operation both clients call,
 * `qm sessions delete <session>` and `qm serve`'s `DELETE /api/sessions/:id`.
 *
 * Delete moves, it does not destroy: the record goes to the trash,
 * `<home>/trash/sessions/<id>.jsonl` (one already there of that name is
 * replaced), and the files kept beside it for that session (its running
 * mark, a start or continue claim) are removed; its outputs folder goes to
 * the trash beside it. Emptying the trash folder
 * removes records for good. Nothing in a record is rewritten (ADR-0003).
 *
 * A running session is refused: one the client runs itself (`isRunning`)
 * and one another process holds by its running mark (running-mark.ts). A
 * record with no `session_end` and nothing holding it (interrupted) can be
 * deleted. A member of a Session Chain can be deleted; the chain is then cut
 * where its record was, as for any missing record (chain.ts).
 */

/** Why a session cannot be deleted. */
export type CannotDeleteReason =
  /** No session has that id (or the prefix fits none, or several). */
  | "unknown"
  /** It is running, in this client or in another process. */
  | "running";

/** A delete refused. `message` says why. */
export class CannotDelete extends Error {
  constructor(
    readonly reason: CannotDeleteReason,
    message: string,
  ) {
    super(message);
  }
}

export type DeleteOptions = {
  /** Group moves preserve all checkpoint references in Trash. Leave collection to the next single delete. */
  deferCollection?: boolean;
  /** A confirmed group contains complete IDs, never prefixes. */
  exact?: boolean;
  /** Whether the client is running this session itself (`qm serve`'s live sessions), so it is refused as running. */
  isRunning?: (sessionId: string) => boolean;
};

export function checkDeletion(session: string, options: DeleteOptions = {}) {
  // A session id is letters, digits and dashes; anything else (a path) is no session, and moves nothing.
  if (!/^[A-Za-z0-9_-]+$/.test(session)) throw new CannotDelete("unknown", `no session "${session}"`);
  let path: string;
  try {
    path = findRecord(session);
  } catch (error) {
    if (error instanceof ReprintError) throw new CannotDelete("unknown", error.message);
    throw error;
  }
  const id = basename(path, ".jsonl");
  if (options.exact && session !== id) throw new CannotDelete("unknown", "The selected session is no longer available.");
  if (options.isRunning?.(id)) throw new CannotDelete("running", `session ${id} is running; end it before deleting it`);
  const pid = runningIn(id);
  if (pid !== undefined) throw new CannotDelete("running", `session ${id} is running in another process (${pid}); end it before deleting it`);

  return { id, path };
}

/** Move a session's record to the trash. Recheck ownership even after a group preflight. */
export function deleteSession(session: string, options: DeleteOptions = {}): { id: string; trashedTo: string } {
  const { id } = checkDeletion(session, options);
  const draft = join(sessionsDir(), id + ".draft.txt");
  return withFileLock(draft, () => moveToTrash(id, draft, options));
}

function moveToTrash(id: string, draft: string, options: DeleteOptions) {
  const { path } = checkDeletion(id, { ...options, exact: true });
  const trash = sessionsTrashDir();
  mkdirSync(trash, { recursive: true });
  const trashedTo = join(trash, `${id}.jsonl`);
  try {
    renameSync(path, trashedTo);
  } catch (error) {
    // The trash on another drive than the records (a QM_HOME spread over links): copy, then remove.
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    copyFileSync(path, trashedTo);
    rmSync(path);
  }
  if (existsSync(draft)) {
    const target = join(trash, basename(draft));
    try {
      renameSync(draft, target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
      copyFileSync(draft, target);
      rmSync(draft);
    }
  }
  forgetHistory(path);
  discardIndex(path);
  // Its full tool outputs (milestone seven) go to the trash with it, so a restored record keeps them.
  const outputs = outputsDir(id);
  if (existsSync(outputs)) {
    const trashedOutputs = join(trash, basename(outputs));
    rmSync(trashedOutputs, { recursive: true, force: true });
    try {
      renameSync(outputs, trashedOutputs);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
      cpSync(outputs, trashedOutputs, { recursive: true });
      rmSync(outputs, { recursive: true, force: true });
    }
  }
  // The checkpoint blobs no record, live or trashed, refers to any more (milestone eight, ticket 09).
  if (!options.deferCollection) collectAfterDelete(qmHome(), trashedTo);
  for (const name of readdirSync(sessionsDir())) {
    if (name.startsWith(`${id}.`) && name !== `${id}.jsonl` && name !== `${id}.draft.txt.lock`) rmSync(join(sessionsDir(), name), { force: true });
  }
  return { id, trashedTo };
}
