import { unavailableReason } from "./checkpoints/change.ts";
import { parseArgs } from "node:util";
import { appendToIdleRecord, readEvents, RecordBusy, type SessionEvent } from "./record.ts";
import { findRecord, ReprintError } from "./reprint.ts";
import { shellReviews } from "./checkpoints/shell-journal.ts";
import { sessionStore } from "./checkpoints/session-store.ts";
import type { CheckpointStore } from "./checkpoints/store.ts";
import { applyRestore, changesOf, planRestore, readIn, selectPartial, unifiedDiff, type ChangeToUndo, type FilePlan, type Restored, type RestoredFile } from "./checkpoints/restore.ts";

/**
 * `qm changes` and `qm restore` (milestone eight, ticket 05): a session's
 * changes to its files, turn by turn, and undoing a turn's or a file's.
 */

/** Thrown for a command called wrongly, or a session that cannot be restored; the CLI prints the message. */
export class RestoreError extends Error {}

type SessionFiles = { path: string; id: string; cwd: string; events: SessionEvent[]; store: CheckpointStore };

function sessionFiles(session: string): SessionFiles {
  let path: string;
  try {
    path = findRecord(session);
  } catch (error) {
    if (error instanceof ReprintError) throw new RestoreError(error.message);
    throw error;
  }
  const events = readEvents(path);
  const start = events.find((event) => event.type === "session_start");
  if (!start) throw new RestoreError(`the record ${path} has no session_start`);
  const cwd = String(start.cwd);
  return { path, id: String(start.sessionId), cwd, events, store: sessionStore(events, cwd) };
}

const blobText = (store: CheckpointStore, sha: string | null): string | null | undefined => {
  if (sha === null) return null;
  return store.get(sha)?.toString("utf8");
};

/** One change as `qm changes` prints it: what it did to which file, and its diff from the stored contents. */
function describeChange(change: ChangeToUndo, store: CheckpointStore, review = false): string {
  if (change.beforeUnavailable) return change.path + "  (review only)\n  " + unavailableReason(change.beforeUnavailable);
  const what = change.before === null ? "created" : change.after === null ? "deleted" : "changed";
  const head = review ? change.path + "  (review only)" : `${change.path}  ${what} by ${change.by} (${change.toolCallId})`;
  if (!change.stored) return `${head}\n  not stored: a binary file, or over 10 MB`;
  const before = blobText(store, change.before);
  const after = blobText(store, change.after);
  if (before === undefined || after === undefined) return `${head}\n  its contents are missing from the checkpoint store`;
  return `${head}\n${unifiedDiff(change.path, before, after)}`;
}

/** `qm changes <session> [--turn N]`: each turn's changed files, with their diffs. */
export function changesCommand(args: string[]): string {
  const { values, positionals } = parseArgs({ args, options: { turn: { type: "string" } }, allowPositionals: true });
  if (positionals.length !== 1) throw new RestoreError("usage: qm changes <session> [--turn N]");
  const turn = values.turn === undefined ? undefined : turnNumber(values.turn);
  const session = sessionFiles(positionals[0]!);
  const changes = changesOf(session.events, turn === undefined ? {} : { turn });
  const reviews = shellReviews(session.events).filter(review => turn === undefined || review.turn === turn);
  if (!reviews.length && changes.length === 0) return `Session ${session.id} recorded no file changes${turn === undefined ? "" : ` in turn ${turn}`}.\n`;
  const out: string[] = [];
  for (const review of reviews) {
    out.push("Interrupted shell in turn " + review.turn, review.note, "");
    for (const file of review.files) out.push(describeChange({ ...file, toolCallId: review.toolCallId, turn: review.turn, seq: -1 }, session.store, true), "");
  }
  let shownTurn: number | undefined;
  for (const change of changes) {
    if (change.turn !== shownTurn) {
      shownTurn = change.turn;
      out.push(`Turn ${change.turn}`, "");
    }
    out.push(describeChange(change, session.store), "");
  }
  return out.join("\n");
}

function turnNumber(text: string): number {
  const turn = Number(text);
  if (!(Number.isInteger(turn) && turn > 0)) throw new RestoreError("--turn takes a turn number, from 1");
  return turn;
}

/** One file of a plan as `qm restore` prints it. */
export function describePlan(file: FilePlan, partial = false): string {
  if (file.result === "applied") {
    const what = file.partial ? "restore matching hunks only" : file.content === null ? "restored (deleted)" : file.current === null ? "restored (recreated)" : "restored";
    return `${file.path}: ${what}\n${file.diff}`;
  }
  if (file.result === "skipped") return `${file.path}: skipped, ${file.reason}`;
  const hunks = file.conflicts.map((hunk) => `The change (${hunk.toolCallId}) did:\n${hunk.changeDid}\nThe file has there now:\n${hunk.fileNow}`);
  const label = partial ? "conflicting hunks left alone" : "conflict, left alone";
  return `${file.path}: ${label}: changed since in the same lines\n${hunks.join("\n\n")}`;
}

/** What `qm restore` needs from the terminal. */
export type RestoreIo = {
  out: (text: string) => void;
  /** Asks the question, resolves to the answer line; undefined when input ended. */
  ask: (question: string) => Promise<string | undefined>;
};

/**
 * `qm restore <session> --turn N [--file path [--partial]] [--yes]`: print the plan, ask,
 * restore the files that apply, record `restored` in the session's record.
 * Returns the exit code: 0 when every file was restored, 2 when any was left
 * alone (a conflict, skipped, or changed meanwhile), 1 when the developer said no.
 */
export async function restoreCommand(args: string[], io: RestoreIo): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    options: { turn: { type: "string" }, file: { type: "string" }, yes: { type: "boolean" }, partial: { type: "boolean" } },
    allowPositionals: true,
  });
  const usage = "usage: qm restore <session> --turn N [--file path [--partial]] [--yes]";
  if (positionals.length !== 1 || (values.turn === undefined && values.file === undefined)) throw new RestoreError(usage);
  const turn = values.turn === undefined ? undefined : turnNumber(values.turn);
  const session = sessionFiles(positionals[0]!);
  const filter = { ...(turn !== undefined ? { turn } : {}), ...(values.file !== undefined ? { file: values.file } : {}) };
  const changes = changesOf(session.events, filter);
  const review = shellReviews(session.events).some(r => (turn === undefined || r.turn === turn) &&
    (!values.file || !r.files.length || r.files.some(file => file.path === values.file)));
  if (review) io.out("Interrupted shell differences require manual review. Run qm changes " + session.id + " to inspect them.\n");
  const scope = [turn !== undefined ? `turn ${turn}` : "", values.file !== undefined ? values.file : ""].filter(Boolean).join(", ");
  if (changes.length === 0) {
    io.out(`Session ${session.id} recorded no file changes in ${scope}; nothing to restore.\n`);
    return review ? 2 : 0;
  }
  let plan = planRestore(changes, readIn(session.cwd), (sha) => session.store.get(sha));
  if (values.partial) {
    if (!values.file) throw new RestoreError("--partial needs --file path");
    const file = plan.files[0]!;
    if (file.result === "conflict" && file.partial) {
      io.out(describePlan(file, true) + "\n\n");
      plan = selectPartial(plan, [file.path]);
    }
  }
  io.out(plan.files.map(file => describePlan(file)).join("\n\n") + "\n\n");
  const applying = plan.files.filter((file) => file.result === "applied").length;
  const leftAlone = plan.files.length - applying;
  if (applying === 0) {
    io.out(`Nothing to restore: ${leftAlone} ${leftAlone === 1 ? "file is" : "files are"} left alone.\n`);
    return 2;
  }
  if (!values.yes) {
    const answer = (await io.ask(`Restore ${applying} ${applying === 1 ? "file" : "files"}? [y/N] `))?.trim().toLowerCase();
    if (answer !== "y" && answer !== "yes") {
      io.out("Nothing restored.\n");
      return 1;
    }
  }
  // Refused before anything is written when the session is running in another qm: its record is its own.
  // The files are written under the same claim as the `restored` event, after the checks.
  try {
    let files: RestoredFile[] = [];
    await appendToIdleRecord(session.path, "restored", (): Restored => {
      files = applyRestore(plan, session.cwd, session.store);
      return { ...filter, toolCallIds: [...new Set(changes.map((change) => change.toolCallId))], files };
    });
    const done = files.filter((file) => file.result === "applied").map((file) => file.path);
    const changed = files.filter((file) => file.result === "changed").map((file) => file.path);
    io.out(`Restored ${done.length} ${done.length === 1 ? "file" : "files"}${done.length > 0 ? `: ${done.join(", ")}` : ""}.\n`);
    if (changed.length > 0) io.out(`Changed while restoring, so left alone: ${changed.join(", ")}.\n`);
    const conflicts = plan.files.filter((file) => file.result !== "applied").map((file) => file.path);
    if (conflicts.length > 0) io.out(`Left alone: ${conflicts.join(", ")}.\n`);
    if (files.some(file => file.partial)) {
      io.out("Only matching hunks were restored. Conflicts remain.\n");
      return 2;
    }
    return review || changed.length + conflicts.length > 0 ? 2 : 0;
  } catch (error) {
    if (error instanceof RecordBusy) throw new RestoreError(error.message);
    throw error;
  }
}
