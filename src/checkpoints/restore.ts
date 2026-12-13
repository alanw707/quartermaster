import { isUtf8 } from "node:buffer";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { applyPatch, structuredPatch, type StructuredPatchHunk } from "diff";
import { replaceFile, withFileLock } from "../file-update.ts";
import type { SessionEvent } from "../record.ts";
import { unavailableReason, type FileChange } from "./change.ts";
import { sha256, storable, type CheckpointStore } from "./store.ts";

/**
 * Restore (milestone eight, ticket 05; ADR-0021): undo a session's changes to
 * its files by reverse-applying each change's hunks onto the file as it is
 * now, as `git revert` does. A hunk someone has changed since (another
 * session, the developer) no longer applies: the file is a conflict and is
 * left alone. Nothing is ever overwritten with a before-image.
 *
 * `changesOf` picks the changes from a record, `planRestore` works out the
 * result per file without writing anything, and `applyRestore` writes only
 * the files that applied. The caller records the result as `restored`.
 */

/** A `file_changed` event to undo, with the turn it was made in. */
export type ChangeToUndo = FileChange & { toolCallId: string; turn: number; seq: number };

/** Which changes to undo: a turn's, some calls', a file's; each given narrows the others. */
export type ChangeFilter = { turn?: number; toolCallIds?: readonly string[]; file?: string };

/** The `toolCallId` of a change found at the session's end (a job's, `ShellScan.finish`), recorded with none. */
export const AT_SESSION_END = "session-end";

/**
 * Reads a record's events in order and says, for each `file_changed`, its
 * turn and call: the turn after the last `turn_usage` before it (a turn cut
 * off by a crash gets its `turn_usage` only at recovery, after it), and its
 * `toolCallId`. A change with no `toolCallId` (found at the session's end)
 * is `AT_SESSION_END`'s, in the turn of the last tool call before it: the
 * turn that left its job running, not a turn that never was.
 */
export function changeTurns(): (event: SessionEvent) => { turn: number; toolCallId: string } | undefined {
  let lastTurn = 0;
  const completed = logicalTurns();
  let callTurn = 0;
  return (event) => {
    lastTurn = completed(event);
    if (event.type === "tool_call") callTurn = lastTurn + 1;
    if (event.type !== "file_changed") return undefined;
    if (typeof event.toolCallId === "string") return { turn: typeof event.logicalTurn === "number" ? event.logicalTurn : lastTurn + 1, toolCallId: event.toolCallId };
    return { turn: callTurn || lastTurn + 1, toolCallId: AT_SESSION_END };
  };
}

/** A fallback can split one logical turn across several model accounting records.
 * Older records identify a split by the immediately following fallback switch. */
export function logicalTurns() {
  let last = 0, splits = 0, legacy = false;
  return (event: SessionEvent): number => {
    if (legacy && event.type === "model_changed" && (event.reason as {kind?: string} | undefined)?.kind === "fallback") {
      splits++;
      last--;
    }
    legacy = false;
    if (event.type === "turn_usage" && typeof event.turn === "number") {
      legacy = typeof event.logicalTurn !== "number";
      last = typeof event.logicalTurn === "number" ? event.logicalTurn - (event.partialTurn ? 1 : 0) : event.turn - splits;
    }
    return last;
  };
}

/** The `file_changed` events of a record that `filter` picks, in call order, each with its turn (`changeTurns`). */
export function changesOf(events: readonly SessionEvent[], filter: ChangeFilter = {}): ChangeToUndo[] {
  const changes: ChangeToUndo[] = [];
  const turnOf = changeTurns();
  const file = filter.file === undefined ? undefined : samePath(filter.file);
  for (const event of events) {
    const at = turnOf(event);
    if (!at) continue;
    const change: ChangeToUndo = {
      path: String(event.path),
      before: (event.before as string | null) ?? null,
      after: (event.after as string | null) ?? null,
      by: event.by as FileChange["by"],
      stored: event.stored !== false,
      ...(event.beforeUnavailable === "ignored" || event.beforeUnavailable === "checkout" ? { beforeUnavailable: event.beforeUnavailable } : {}),
      toolCallId: at.toolCallId,
      turn: at.turn,
      seq: event.seq,
    };
    if (filter.turn !== undefined && change.turn !== filter.turn) continue;
    if (filter.toolCallIds && !filter.toolCallIds.includes(change.toolCallId)) continue;
    if (file !== undefined && samePath(change.path) !== file) continue;
    changes.push(change);
  }
  return changes;
}

/** A path as the tools show it (relative, `/`), compared without case on Windows. */
function samePath(path: string): string {
  const shown = path.replaceAll("\\", "/").replace(/^\.\//, "");
  return process.platform === "win32" ? shown.toLowerCase() : shown;
}

/** One hunk of a change that no longer applies: what the change did there, and what the file has now. */
export type ConflictHunk = {
  toolCallId: string;
  /** The change's hunk, before → after, as unified diff lines (`@@`, then ` `, `-`, `+`). */
  changeDid: string;
  /** The file's lines now where the change's "after" lines were expected; "" when the file is gone. */
  fileNow: string;
};

/** The plan for one file. `current`: its SHA-256 as planned (null: absent), so a change meanwhile is caught when applying. */
export type FilePlan =
  | {
      path: string;
      result: "applied";
      toolCallIds: string[];
      current: string | null;
      /** The file's content after the restore, null when the restore deletes it. */
      content: string | null;
      /** A unified diff of the file now → after the restore. */
      diff: string;
      partial?: true;
    }
  | { path: string; result: "conflict"; toolCallIds: string[]; current: string | null; conflicts: ConflictHunk[]; partial?: { content: string; diff: string } }
  | { path: string; result: "skipped"; toolCallIds: string[]; current: string | null; reason: string };

export type RestorePlan = { files: FilePlan[] };

/** The file's bytes now, relative to the session's folder; null when there is no file. */
export type ReadCurrent = (path: string) => Uint8Array | null;
/** A stored content by its SHA-256; undefined when it is not in the store. */
export type GetBlob = (sha: string) => Uint8Array | undefined;

const text = (bytes: Uint8Array) => Buffer.from(bytes).toString("utf8");

/**
 * Work out a restore, writing nothing: for each file the changes touched, in
 * the order the files were first changed, undo its changes in reverse call
 * order onto its content now. A change whose file is as it left it is undone
 * exactly; otherwise its hunks are reverse-applied (each must find its
 * "after" lines unchanged, at or near their place), and one that does not
 * apply makes the file a conflict. A change the file no longer shows (it is
 * as before the change already) is passed over.
 *
 * - created by a change: undone by deleting it, only while it is as created;
 * - deleted by a change: undone by recreating it, only while it is absent;
 * - skipped: a content not stored (binary, over 10 MB) or missing from the store, or a file now binary or too large.
 */
export function planRestore(changes: readonly ChangeToUndo[], readCurrent: ReadCurrent, getBlob: GetBlob): RestorePlan {
  const byFile = new Map<string, ChangeToUndo[]>();
  for (const change of changes) {
    const key = samePath(change.path);
    byFile.set(key, [...(byFile.get(key) ?? []), change]);
  }
  return { files: [...byFile.values()].map((fileChanges) => planFile(fileChanges, readCurrent, getBlob)) };
}

function planFile(changes: ChangeToUndo[], readCurrent: ReadCurrent, getBlob: GetBlob): FilePlan {
  const ordered = [...changes].sort((a, b) => a.seq - b.seq);
  const path = ordered.at(-1)!.path;
  const toolCallIds = [...new Set(ordered.map((change) => change.toolCallId))];
  const bytes = readCurrent(path);
  const current = bytes === null ? null : sha256(bytes);
  const skipped = (reason: string): FilePlan => ({ path, result: "skipped", toolCallIds, current, reason });
  const unavailable = ordered.find(c => c.beforeUnavailable)?.beforeUnavailable;
  if (unavailable) return skipped(unavailableReason(unavailable));
  if (bytes !== null && !storable(bytes)) return skipped("the file is now binary or over 10 MB");
  if (bytes && !isUtf8(bytes)) return skipped("the file is not UTF-8 text");
  /** The contents a change names, or why they cannot be had. */
  const contents = (change: ChangeToUndo): { before: string | null; after: string | null } | string => {
    if (!change.stored) return "its contents were not stored (a binary file, or over 10 MB)";
    const get = (sha: string | null) => (sha === null ? null : getBlob(sha));
    const before = get(change.before);
    const after = get(change.after);
    if (before === undefined || after === undefined) return "its contents are missing from the checkpoint store";
    if ((before && !isUtf8(before)) || (after && !isUtf8(after))) return "the stored change is not UTF-8 text";
    return { before: before === null ? null : text(before), after: after === null ? null : text(after) };
  };
  const now = bytes === null ? null : text(bytes);
  let state: string | null = now;
  for (const change of ordered.toReversed()) {
    const got = contents(change);
    if (typeof got === "string") return skipped(got);
    const stateSha = state === null ? null : sha256(state);
    // Already as before the change: nothing of it to undo.
    if (stateSha === change.before) continue;
    // As the change left it: undone exactly.
    if (stateSha === change.after) {
      state = got.before;
      continue;
    }
    const conflict = (conflicts: ConflictHunk[]): FilePlan => {
      const file: FilePlan = { path, result: "conflict", toolCallIds, current, conflicts };
      // Only combine a continuous chain of text edits. A create/delete,
      // missing checkpoint or intervening external edit has no safe net diff.
      if (now === null || ordered.some((c, i) => !c.stored || !c.before || !c.after ||
        (i > 0 && c.before !== ordered[i - 1]!.after))) return file;
      const first = contents(ordered[0]!);
      const last = contents(ordered.at(-1)!);
      if (typeof first === "string" || typeof last === "string" || first.before === null || last.after === null) return file;
      const candidate = reverseApply(first.before, last.after, now, change.toolCallId);
      if (candidate.content !== now && candidate.conflicts.length && storable(Buffer.from(candidate.content))) {
        file.partial = { content: candidate.content, diff: unifiedDiff(path, now, candidate.content) };
      }
      return file;
    };
    // Created, then changed since, or deleted, then created again, or edited, then deleted: someone else's work is there now.
    if (got.before === null || got.after === null || state === null) {
      const did = structuredPatch(path, path, got.before ?? "", got.after ?? "", "", "", { context: 3 });
      return conflict([{ toolCallId: change.toolCallId, changeDid: did.hunks.map(hunkText).join("\n"), fileNow: state ?? "" }]);
    }
    const reversed = reverseApply(got.before, got.after, state, change.toolCallId);
    if (reversed.conflicts.length) return conflict(reversed.conflicts);
    state = reversed.content;
  }
  if (state === now) return skipped("its changes are undone already");
  return { path, result: "applied", toolCallIds, current, content: state, diff: unifiedDiff(path, now, state) };
}

/**
 * The change before → after undone in `current`: each of its hunks, last
 * first so the earlier ones' line numbers hold, reversed and applied where
 * its "after" lines are found unchanged (at the expected line, or the
 * nearest place `applyPatch` finds them). Every hunk that does not apply is
 * returned as a conflict.
 */
function reverseApply(before: string, after: string, current: string, toolCallId: string): { content: string; conflicts: ConflictHunk[] } {
  const patch = structuredPatch("a", "b", before, after, "", "", { context: 3 });
  const conflicts: ConflictHunk[] = [];
  let content = current;
  for (const hunk of patch.hunks.toReversed()) {
    // With a diverged file even a single surviving copy can be the wrong
    // one. Require a unique whole-line match in both images and after edits.
    const context = hunk.lines.filter(line => line.startsWith(" ") || line.startsWith("+")).map(line => line.slice(1)).join("\n");
    const needle = "\n" + context + "\n";
    const unique = (source: string) => {
      const lines = "\n" + source + (source.endsWith("\n") ? "" : "\n");
      const at = lines.indexOf(needle);
      return at >= 0 && at === lines.lastIndexOf(needle);
    };
    const applied = !!context && unique(after) && unique(current) && (content === current || unique(content)) && applyPatch(content, { oldFileName: "b", newFileName: "a", oldHeader: "", newHeader: "", hunks: [reverseHunk(hunk)] });
    if (applied === false) {
      const lines = content.split("\n");
      const from = Math.max(0, hunk.newStart - 1);
      conflicts.unshift({ toolCallId, changeDid: hunkText(hunk), fileNow: lines.slice(from, from + Math.max(hunk.newLines, 1)).join("\n") });
      continue;
    }
    content = applied;
  }
  return { conflicts, content };
}

/** Promote only explicit selections from a held preview. The original hash is
 * still checked under the file lock. The client never supplies file bytes. */
export function selectPartial(plan: RestorePlan, paths: readonly string[]): RestorePlan {
  const selected = new Set(paths);
  const files = plan.files.map((file): FilePlan => {
    if (file.result !== "conflict" || !file.partial || !selected.delete(file.path)) return file;
    const { path, current, toolCallIds } = file;
    return { path, current, toolCallIds, result: "applied", partial: true, ...file.partial };
  });
  if (selected.size) throw new Error("Select only files with matching hunks in this preview.");
  return { files };
}

/** A hunk turned around: what it added is removed, what it removed added back. */
function reverseHunk(hunk: StructuredPatchHunk): StructuredPatchHunk {
  return {
    oldStart: hunk.newStart,
    oldLines: hunk.newLines,
    newStart: hunk.oldStart,
    newLines: hunk.oldLines,
    lines: hunk.lines.map((line) => (line.startsWith("+") ? "-" + line.slice(1) : line.startsWith("-") ? "+" + line.slice(1) : line)),
  };
}

/** A hunk as unified diff lines. */
export function hunkText(hunk: StructuredPatchHunk): string {
  return [`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`, ...hunk.lines].join("\n");
}

/** A unified diff of `from` → `to` (null: no file), hunks only, under `--- path` and `+++ path` lines. */
export function unifiedDiff(path: string, from: string | null, to: string | null): string {
  const patch = structuredPatch(path, path, from ?? "", to ?? "", "", "", { context: 3 });
  const head = [`--- ${from === null ? "/dev/null" : path}`, `+++ ${to === null ? "/dev/null" : path}`];
  return [...head, ...patch.hunks.map(hunkText)].join("\n");
}

/** What a restore did to one file, as `restored` records it: its SHA-256 before and after (null: no file). */
export type RestoredFile = {
  path: string;
  /** `changed`: an applied file that changed between the plan and the write, so it was left alone. */
  result: "applied" | "conflict" | "skipped" | "changed";
  partial?: true;
  before: string | null;
  after: string | null;
};

/** The `restored` event's fields. Not a message: the rebuild check (ADR-0013) passes over it. */
export type Restored = { turn?: number; file?: string; toolCallIds: string[]; files: RestoredFile[] };

/**
 * Carry out a plan in the session's folder `cwd`: each applied file is
 * written (`replaceFile`), deleted or recreated, under its file lock, and
 * only while it is still as planned; a conflict or a skipped file is never
 * touched. With `store`, the contents replaced and written are checkpointed
 * first, so a restore's own change can be looked at and undone.
 */
export function applyRestore(plan: RestorePlan, cwd: string, store?: CheckpointStore): RestoredFile[] {
  return plan.files.map((file): RestoredFile => {
    if (file.result !== "applied") return { path: file.path, result: file.result, before: file.current, after: file.current };
    const full = isAbsolute(file.path) ? file.path : resolve(join(cwd, file.path));
    return withFileLock(full, (): RestoredFile => {
      const bytes = readIn(cwd)(full);
      const now = bytes === null ? null : sha256(bytes);
      if (now !== file.current) return { path: file.path, result: "changed", before: now, after: now };
      if (store && bytes !== null && storable(bytes)) store.keep(bytes);
      if (file.content === null) {
        rmSync(full, { force: true });
        return { path: file.path, result: "applied", before: now, after: null };
      }
      const content = Buffer.from(file.content, "utf8");
      const after = store ? store.keep(content).sha256 : sha256(content);
      mkdirSync(dirname(full), { recursive: true });
      replaceFile(full, content, 0o666);
      return { path: file.path, result: "applied", before: now, after, ...(file.partial ? { partial: true } : {}) };
    });
  });
}

/** The file's bytes in `cwd`, null when there is none: `planRestore`'s `readCurrent` for a folder. */
export function readIn(cwd: string): ReadCurrent {
  return (path) => {
    try {
      return readFileSync(isAbsolute(path) ? path : join(cwd, path));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  };
}
