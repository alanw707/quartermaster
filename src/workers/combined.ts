import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { structuredPatch } from "diff";
import { gitRepo } from "../checkpoints/git.ts";
import { applyRestore, planRestore, readIn, type ChangeToUndo, type ConflictHunk, type RestoredFile, type RestorePlan } from "../checkpoints/restore.ts";
import { sha256, storable, type CheckpointStore } from "../checkpoints/store.ts";
import type { Verdict } from "../checks/verdict.ts";
import type { NewEvent } from "../record.ts";
import { GitFailed } from "../workspace.ts";

/**
 * The Combined view and accepting (milestone ten, ticket 06; ADR-0023): what each writing Worker changed in
 * its worktree against the commit it started from, the conflicts between workers (the same file, overlapping
 * hunks), and accepting a worker's changes into its chief's folder by milestone eight's patching (ADR-0021).
 *
 * Accept is a forward three-way patch: base (the start head) → the worker's file, applied onto the chief's
 * file now. That is a restore turned around: undoing a change whose "before" is the worker's file and whose
 * "after" is the base turns the base's lines into the worker's, so `planRestore` and `applyRestore` do the
 * work, a hunk that no longer applies stops the file as a conflict, and nothing is written for it.
 *
 * Git runs with `Bun.spawn` and its arguments as a list: nothing passes through a shell.
 */

/** One file a worker changed: its path from the top of the worktree (`/`), its bytes at the start head and now (null: no file). */
export type WorkerFile = { path: string; base: Uint8Array | null; theirs: Uint8Array | null };

async function git(cwd: string, args: string[]): Promise<{ code: number; out: Uint8Array; err: string }> {
  const child = Bun.spawn(["git", "-C", cwd, "-c", "core.quotepath=off", ...args], { stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  const [out, err, code] = await Promise.all([new Response(child.stdout).arrayBuffer(), new Response(child.stderr).text(), child.exited]);
  return { code, out: new Uint8Array(out), err };
}

const names = (bytes: Uint8Array) => Buffer.from(bytes).toString("utf8").split("\0").filter(Boolean);

/**
 * Every file a worktree holds otherwise than `startHead` did: tracked files changed since (committed or not),
 * and untracked files not ignored. The base is the start head's file as a checkout writes it (`cat-file
 * --filters`, so line endings match the files on disk). A file whose bytes are the same both sides (a mode
 * change) is left out. `GitFailed` when git cannot say.
 */
export async function workerFiles(worktree: string, startHead: string): Promise<WorkerFile[]> {
  const [tracked, untracked] = await Promise.all([
    git(worktree, ["diff", "--name-status", "-z", "--no-renames", startHead, "--"]),
    git(worktree, ["ls-files", "--others", "--exclude-standard", "-z"]),
  ]);
  if (tracked.code !== 0) throw new GitFailed(`git diff ${startHead} failed in ${worktree}: ${tracked.err.trim() || `exit code ${tracked.code}`}`);
  if (untracked.code !== 0) throw new GitFailed(`git ls-files failed in ${worktree}: ${untracked.err.trim() || `exit code ${untracked.code}`}`);

  // No renames means exactly one path per status. A staged deletion recreated as
  // untracked still has a base, so let the diff take precedence over ls-files.
  const hasBase = new Map(names(untracked.out).map((path) => [path, false]));
  const entries = names(tracked.out);
  for (let i = 0; i < entries.length; i += 2) hasBase.set(entries[i + 1]!, entries[i] !== "A");

  async function read(path: string): Promise<WorkerFile | null> {
    let base: Uint8Array | null = null;
    if (hasBase.get(path)) {
      const shown = await git(worktree, ["cat-file", "--filters", `${startHead}:${path}`]);
      if (shown.code !== 0) throw new GitFailed(`Could not read the original ${path} in ${worktree}: ${shown.err.trim()}`);
      base = shown.out;
    }
    let theirs: Uint8Array | null;
    try {
      theirs = readFileSync(join(worktree, path));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      theirs = null;
    }
    if (base === null ? theirs === null : theirs !== null && Buffer.from(base).equals(theirs)) return null;
    return { path, base, theirs };
  }

  const paths = [...hasBase.keys()].sort();
  const files: WorkerFile[] = [];
  // Preserve stable path order and bound concurrent checkout filters on large diffs.
  for (let i = 0; i < paths.length; i += 4) {
    const batch = await Promise.all(paths.slice(i, i + 4).map(read));
    for (const file of batch) if (file) files.push(file);
  }
  return files;
}

/** A worker's file as the conflict check reads it: text, or for a binary file (or one over 10 MB) its SHA-256s. */
export type ComparedFile = { path: string; base: string | null; theirs: string | null; binary?: boolean };

/** A file's bytes as `ComparedFile` takes them. */
export function compared(file: WorkerFile): ComparedFile {
  const binary = (file.base !== null && !storable(file.base)) || (file.theirs !== null && !storable(file.theirs));
  const read = (bytes: Uint8Array | null) => (bytes === null ? null : binary ? sha256(bytes) : Buffer.from(bytes).toString("utf8"));
  return { path: file.path, base: read(file.base), theirs: read(file.theirs), ...(binary ? { binary: true } : {}) };
}

/** Lines of the base a hunk replaces, 0-based, end exclusive; an insertion is empty (`start === end`), before line `start`. */
export type Span = { start: number; end: number };

/** The spans of the base that `base` → `theirs` changes, hunk by hunk, with no context. Pure. */
export function changedSpans(base: string, theirs: string): Span[] {
  return structuredPatch("a", "b", base, theirs, "", "", { context: 0 }).hunks.map((hunk) => ({ start: hunk.oldStart - 1, end: hunk.oldStart - 1 + hunk.oldLines }));
}

/** Whether two hunks touch the same lines of the base: overlapping spans, or an insertion at or inside the other's. */
export function spansOverlap(a: Span, b: Span): boolean {
  if (a.start === a.end || b.start === b.end) return Math.max(a.start, b.start) <= Math.min(a.end, b.end);
  return a.start < b.end && b.start < a.end;
}

/** Two workers' changes to one file that cannot both be applied as they are. */
export type WorkerConflict = {
  path: string;
  workers: [string, string];
  /** Why, in words. */
  reason: string;
  /** For changes in the same lines: the base's lines (1-based, inclusive) each pair of hunks touches. */
  lines?: { a: [number, number]; b: [number, number] }[];
};

const key = (path: string) => (process.platform === "win32" ? path.toLowerCase() : path);
const lineRange = (span: Span): [number, number] => [span.start + 1, Math.max(span.start + 1, span.end)];

/**
 * The conflicts between workers' changes, pair by pair (spec: same file, overlapping hunks). Two workers
 * leaving a file the same are no conflict. Otherwise: both created it, one deleted what the other changed,
 * both changed a binary file, or hunks of the two touch the same lines of the base. Pure.
 */
export function conflictsBetween(workers: readonly { workerId: string; files: readonly ComparedFile[] }[]): WorkerConflict[] {
  const found: WorkerConflict[] = [];
  for (let i = 0; i < workers.length; i++) {
    for (let j = i + 1; j < workers.length; j++) {
      const a = workers[i]!;
      const b = workers[j]!;
      const theirs = new Map(b.files.map((file) => [key(file.path), file]));
      for (const fa of a.files) {
        const fb = theirs.get(key(fa.path));
        if (!fb || fa.theirs === fb.theirs) continue;
        const pair: [string, string] = [a.workerId, b.workerId];
        const conflict = (reason: string, lines?: WorkerConflict["lines"]) => found.push({ path: fa.path, workers: pair, reason, ...(lines ? { lines } : {}) });
        if (fa.binary || fb.binary) conflict("both changed it, and it is a binary file (or over 10 MB)");
        else if (fa.base === null || fb.base === null) conflict("both created it");
        else if (fa.theirs === null || fb.theirs === null) conflict("one deleted it, the other changed it");
        else {
          const sa = changedSpans(fa.base, fa.theirs);
          const sb = changedSpans(fb.base, fb.theirs);
          const lines = sa.flatMap((x) => sb.filter((y) => spansOverlap(x, y)).map((y) => ({ a: lineRange(x), b: lineRange(y) })));
          if (lines.length > 0) conflict("both changed the same lines", lines);
        }
      }
    }
  }
  return found;
}

/** One file of an accept as worked out: applied (the chief's file now, and after), a conflict, or skipped (why). */
export type AcceptFile =
  | { path: string; result: "applied"; current: string | null; now: string | null; content: string | null; diff: string }
  /** `conflicts`: each hunk of the worker's that does not apply, as the worker made it (base → its file), and the chief's lines there now. */
  | { path: string; result: "conflict"; current: string | null; conflicts: ConflictHunk[] }
  | { path: string; result: "skipped"; current: string | null; reason: string };

/** An accept worked out, nothing written: the files as the app shows them, and the plan `applyAccept` carries out. */
export type AcceptPlan = { files: AcceptFile[]; plan: RestorePlan };

/** A hunk the other way round: `@@ -a +b @@` swapped, `+` and `-` lines swapped. Restore's hunks come undo-wise; an accept shows them as made. */
function flipHunks(unified: string): string {
  const out: string[] = [];
  // A run of changed lines, removals first, as a diff shows them.
  let removed: string[] = [];
  let added: string[] = [];
  const flush = () => {
    out.push(...removed, ...added);
    removed = [];
    added = [];
  };
  for (const line of unified.split("\n")) {
    if (line.startsWith("+")) removed.push("-" + line.slice(1));
    else if (line.startsWith("-")) added.push("+" + line.slice(1));
    else {
      flush();
      const head = /^@@ -(\S+) \+(\S+) @@(.*)$/.exec(line);
      out.push(head ? `@@ -${head[2]} +${head[1]} @@${head[3]}` : line);
    }
  }
  flush();
  return out.join("\n");
}

const SKIPPED: Record<string, string> = {
  "its changes are undone already": "the chief's file is already as the worker left it",
  "its contents were not stored (a binary file, or over 10 MB)": "a binary file, or over 10 MB: copy it by hand if you want it",
};

/** The chief's path for a worker's file: from the chief's folder, `/`, as the tools and the record give paths. */
function chiefPath(chiefCwd: string, top: string, path: string): string {
  return relative(chiefCwd, join(top, path)).replaceAll("\\", "/");
}


/** A fresh Git worktree may use CRLF while the unchanged chief file uses LF,
 * or the reverse. Match only a pure checkout conversion, preserving every
 * other difference for the normal three-way merge and stale plan guard. */
function matchCheckout(file: WorkerFile, current: Uint8Array | null): WorkerFile {
  if (!current || !file.base || !file.theirs || !storable(file.base) || !storable(file.theirs) || !storable(current)) return file;
  const text = (bytes: Uint8Array) => Buffer.from(bytes).toString("utf8");
  const base = text(file.base);
  const now = text(current);
  if (base === now || base.replaceAll("\r\n", "\n") !== now.replaceAll("\r\n", "\n")) return file;
  const ending = (s: string) => s.includes("\r\n") ? (/(?<!\r)\n/.test(s) ? null : "\r\n") : "\n";
  const eol = ending(now);
  const next = text(file.theirs);
  if (!eol || !ending(base) || !ending(next) || [base, now, next].some(s => s.includes("\uFFFD"))) return file;
  return { path: file.path, base: current, theirs: Buffer.from(next.replace(/\r?\n/g, eol)) };
}

/**
 * Work out accepting a worker's changes into the chief's folder `chiefCwd`, writing nothing: for each file
 * the worker changed, its hunks (start head → the worker's file) applied onto the chief's file now. A file
 * the chief has not touched since takes the worker's whole; one the chief changed elsewhere takes the
 * worker's hunks around those changes; one changed in the same lines is a conflict. `files` from `workerFiles`.
 */
export function planAccept(files: readonly WorkerFile[], chiefCwd: string): AcceptPlan {
  const top = gitRepo(chiefCwd)?.top ?? chiefCwd;
  const blobs = new Map<string, Uint8Array>();
  const keep = (bytes: Uint8Array | null) => {
    if (bytes === null) return null;
    const sha = sha256(bytes);
    blobs.set(sha, bytes);
    return sha;
  };
  // A restore of the change "the worker's file → the base" turns the base into the worker's file.
  const read = readIn(chiefCwd);
  const changes = files.map(f => matchCheckout(f, read(chiefPath(chiefCwd, top, f.path)))).map(
    (file, seq): ChangeToUndo => ({
      path: chiefPath(chiefCwd, top, file.path),
      before: keep(file.theirs),
      after: keep(file.base),
      by: "worker",
      stored: (file.base === null || storable(file.base)) && (file.theirs === null || storable(file.theirs)),
      toolCallId: "accept",
      turn: 0,
      seq,
    }),
  );
  const plan = planRestore(changes, read, (sha) => blobs.get(sha));
  const shown = plan.files.map((file): AcceptFile => {
    if (file.result === "applied") {
      const bytes = read(file.path);
      return { path: file.path, result: "applied", current: file.current, now: bytes === null ? null : Buffer.from(bytes).toString("utf8"), content: file.content, diff: file.diff };
    }
    if (file.result === "conflict") {
      return { path: file.path, result: "conflict", current: file.current, conflicts: file.conflicts.map((hunk) => ({ ...hunk, toolCallId: "accept", changeDid: flipHunks(hunk.changeDid) })) };
    }
    return { path: file.path, result: "skipped", current: file.current, reason: SKIPPED[file.reason] ?? file.reason };
  });
  return { files: shown, plan };
}

/** The `toolCallId` an accepted worker's `file_changed` events carry: no call of the chief's made them. */
export const acceptCallId = (workerId: string) => `accept-${workerId}`;

/** Which worker an accept is of: its id, its job, and the chief's `delegate` call. */
export type AcceptedWorker = { workerId: string; job: number; toolCallId: string };

/**
 * Carry out an accept in the chief's folder `cwd`, and say what to record: each applied file is written under
 * its lock and only while it is as planned (`applyRestore`), its contents before and after kept in the chief's
 * checkpoint store; a conflicting or skipped file is never touched. The events: a `file_changed { by:
 * "worker" }` per file written (restorable as any change), then `worker_accepted` with every file's outcome.
 * Neither is a message: the rebuild check passes over them.
 */
export function applyAccept(plan: AcceptPlan, cwd: string, store: CheckpointStore, worker: AcceptedWorker): { files: RestoredFile[]; events: NewEvent[] } {
  const files = applyRestore(plan.plan, cwd, store);
  const events: NewEvent[] = files
    .filter((file) => file.result === "applied")
    .map((file) => ({
      type: "file_changed",
      fields: { toolCallId: acceptCallId(worker.workerId), path: file.path, before: file.before, after: file.after, by: "worker", stored: true, worker: worker.workerId },
    }));
  events.push({ type: "worker_accepted", fields: { toolCallId: worker.toolCallId, workerId: worker.workerId, job: worker.job, files } });
  return { files, events };
}

/** Where an accept goes: the chief's folder and store, how its record is written, and its checks. */
export type AcceptTarget = {
  cwd: string;
  store: CheckpointStore;
  /** Record the events `make` gives, between the chief's turns; `make` does the writing, only once they can be recorded. */
  record(make: () => readonly NewEvent[]): Promise<unknown> | unknown;
  /**
   * The chief's checks on the combined state (milestone nine), run once the accept is recorded: a verdict,
   * or "started" when they run on in the background (`qm serve`'s Verify). Undefined: the chief has no
   * checks, or is not running here to run them.
   */
  runChecks?: () => Promise<Verdict> | "started" | "not run";
};

/** What an accept did: each file's outcome, and the chief's checks: their verdict, started, or not run (none, or the chief is not running). */
export type AcceptDone = { files: RestoredFile[]; checks: "ran" | "started" | "not run"; verdict?: Verdict };

/** Accept a worker's planned changes into its chief (`applyAccept`), record them, then run the chief's checks when anything was written. */
export async function acceptWorker(plan: AcceptPlan, worker: AcceptedWorker, target: AcceptTarget): Promise<AcceptDone> {
  let files: RestoredFile[] = [];
  await target.record(() => {
    const done = applyAccept(plan, target.cwd, target.store, worker);
    files = done.files;
    return done.events;
  });
  if (!target.runChecks || !files.some((file) => file.result === "applied")) return { files, checks: "not run" };
  const ran = target.runChecks();
  if (ran === "started" || ran === "not run") return { files, checks: ran };
  return { files, checks: "ran", verdict: await ran };
}

/** What a `worker_accepted` event counts: how many files each way. */
export function acceptedCounts(files: readonly RestoredFile[]): { applied: number; conflict: number; skipped: number; changed: number } {
  const count = (result: RestoredFile["result"]) => files.filter((file) => file.result === result).length;
  return { applied: count("applied"), conflict: count("conflict"), skipped: count("skipped"), changed: count("changed") };
}
