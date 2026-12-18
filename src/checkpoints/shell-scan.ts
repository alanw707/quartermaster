import { isUtf8 } from "node:buffer";
import { readFileSync, statSync, type BigIntStats } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { UndescribedTool } from "../tools/context.ts";
import type { FileChange } from "./change.ts";
import { regularPath, regularStat } from "./shell-journal.ts";
import { git, gitAsync, statusPaths, type GitRepo } from "./git.ts";
import type { CheckpointStore, Kept } from "./store.ts";

/** Past this many untracked files listed, the rest are left unscanned (`Snapshot.unscanned`), not all hashed. */
export const UNTRACKED_CAP = 2_000;
/** How long an async snapshot hashes before it lets the event loop run. */
const SLICE_MS = 8;
/** A file modified this recently before it is read is hashed again next time, whatever its lstat says. */
const RACY_MS = 2_000;
/** A remembered hash is kept in the store again after this long, well within the checkpoints' grace (`BLOB_GRACE_MS`). */
const REVERIFY_MS = 10 * 60 * 1000;

/** What a file's lstat says of its content: unchanged while all of these are. */
const statKey = (stat: BigIntStats) => [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join("/");

/**
 * Changes made by shell commands (milestone eight, ticket 02; ADR-0021): in a
 * git repository, a status snapshot is taken before and after each `shell`
 * command, and every file whose content changed, appeared or vanished is
 * reported as a `FileChange` with `by: "shell"`, in the result's `details.changes`.
 * The runner records each as `file_changed` right before the call's `tool_result`,
 * as it does `write`'s and `edit`'s `details.change`.
 *
 * Only files git lists are scanned: modified, deleted and untracked ones inside
 * the session's folder. Ignored names stay in memory only to guard against
 * a later change to ignore rules. Their contents are never scanned while ignored.
 * Outside git nothing is scanned. The session facts say so.
 *
 * A change's before-image is the file as it was right before the command: its
 * hash from the first snapshot (stored then), or HEAD's content for a file git
 * did not list (it was clean). That is the last one known (an earlier change of
 * the session's, the `workspace` event's dirty file, HEAD's content), unless
 * someone else changed the file between commands; then only the command's own
 * change is attributed to it.
 *
 * What a scan cannot see:
 * - a file clean before and clean after whose content changed (a `git checkout`
 *   or `git reset --hard` of clean files): HEAD moved, and the model is told (ticket 04);
 * - a change made during the command by someone else (another session, the
 *   developer) is attributed to the command;
 * - what a process the command left running changes after the command ends,
 *   unless it is a job (below);
 * - in a folder with more than `UNTRACKED_CAP` untracked files, a change to an
 *   untracked file past the cap: those are listed as unscanned, not hashed.
 *
 * A snapshot runs git in the background and reads only the files whose lstat
 * changed since the scan before (`ShellScan.hashed`), so on a large checkout it
 * neither stalls the other sessions of `qm serve` nor reads every dirty file twice a call.
 *
 * Jobs (milestone seven): a command that runs on as a job keeps writing after
 * its shell call returns. While the session has a job running, the scan keeps
 * the last snapshot it took (`since`), and the `job` tool is scanned too: a
 * `job` call's before-image is that snapshot, so what a job wrote between
 * calls is reported by the `job` call that observed it, `by: "job"`. A `shell`
 * call made meanwhile still takes its own before snapshot; what changed since
 * the last one is reported with its changes, `by: "job"`, ahead of its own.
 * At the session's end, after its jobs stop, `finish` scans once more, and the
 * runner records what it finds with no `toolCallId`. Once no job is known to
 * run, `since` is dropped, so a developer's edit between calls is never
 * blamed on a job; while one runs, it is.
 *
 * The stale-file guard (`SeenFiles`) is deliberately not told of shell changes:
 * the model did not see the file's new content through `read`, so an `edit` or
 * `write` after a shell command changed the file is refused until it reads it again.
 */

/** A file as a snapshot lists it: its content's SHA-256 and whether the store kept it, or null for a listed file that is gone. */
export type Listed = Kept | null;

/** What git lists in the session's folder at one moment: HEAD then, and each listed file by its path relative to the folder. */
export type Snapshot = {
  head: string | null;
  branch?: string;
  files: Map<string, Listed>;
  /** Every listed file is in `files`: none unreadable, none left unscanned. */
  complete?: boolean;
  /** Every listed file is in `files` or `unscanned`: none was unreadable. */
  listed?: boolean;
  /**
   * Untracked files listed past `UNTRACKED_CAP`, neither read nor hashed: the
   * snapshot is not complete, and a change to one of them is not reported.
   */
  unscanned?: Set<string>;
  sizes?: Map<string, number> | undefined;
  /** Ignore matches are local to the running scan. Never put them in the journal. */
  ignored?: Set<string>;
};

/**
 * A file that may have changed between two snapshots: its listing before and
 * after, `undefined` on a side where git did not list it (the file was clean:
 * its content is HEAD's).
 */
export type Candidate = { path: string; before?: Listed; after?: Listed };

const hashOf = (listed: Listed) => (listed === null ? null : listed.sha256);

/**
 * The files whose content may have changed between `before` and `after`: listed
 * on both sides with a different hash (or present on one and gone on the other),
 * or listed on one side only. A file listed on one side only is clean on the
 * other, so whether its content changed is decided by HEAD's content
 * (`ShellScan.changes` reads it). Pure; in the order of `before`, then `after`'s new paths.
 */
export function diffSnapshots(before: Snapshot, after: Snapshot): Candidate[] {
  const candidates: Candidate[] = [];
  for (const [path, was] of before.files) {
    // Not scanned on one side: nothing is known of its content there.
    if (after.unscanned?.has(path)) continue;
    if (!after.files.has(path)) {
      candidates.push({ path, before: was });
      continue;
    }
    const now = after.files.get(path)!;
    if (hashOf(was) !== hashOf(now)) candidates.push({ path, before: was, after: now });
  }
  for (const [path, now] of after.files) {
    if (!before.files.has(path) && !before.unscanned?.has(path)) candidates.push({ path, after: now });
  }
  return candidates;
}

const inside = (root: string, full: string) => {
  const rel = relative(root, full);
  return !(rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel));
};

/** Read a file; null when it is not there, undefined when it cannot be read as a file (a folder: a submodule). */
function readOrNull(full: string): Buffer | null | undefined {
  try {
    return readFileSync(full);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : undefined;
  }
}

/** Run git and keep its stdout as bytes (a file's content), or undefined when it fails. */
function gitBytes(cwd: string, args: string[]): Buffer | undefined {
  try {
    const run = Bun.spawnSync(["git", ...args], {
      cwd,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" },
    });
    return run.exitCode === 0 ? Buffer.from(run.stdout) : undefined;
  } catch {
    return undefined;
  }
}

const indexKey = (path: string) => process.platform === "win32" ? path.toLowerCase() : path;

/** Git reports an ignored directory once, with a trailing slash. */
function previouslyIgnored(ignored: Set<string> | undefined, path: string): boolean {
  if (!ignored?.size) return false;
  path = indexKey(path);
  if (ignored.has(path)) return true;
  for (let i = path.indexOf("/"); i >= 0; i = path.indexOf("/", i + 1)) {
    if (ignored.has(path.slice(0, i + 1))) return true;
  }
  return false;
}

/** The shell scan of one session: its folder, its repository and its store. */
export class ShellScan {
  private readonly cwd: string;
  /** The changes of a call whose command failed (timed out, interrupted): a failed call's result has no details to carry them. */
  private readonly failed = new Map<string, FileChange[]>();
  /** The last snapshot taken, kept while a job runs; undefined when none does. */
  private since: Snapshot | undefined;
  /** The jobs the scan knows to be running: started by a shell call, not yet seen ended by a job call. */
  private readonly running = new Set<number>();

  private indexPath?: string;
  private sizes?: { stamp: string; byPath: Map<string, number> };

  /** A clean file may use LF while Git would check it out as CRLF. The
   * index's stat cache distinguishes these without reading every file.
   * Keep a snapshot until Git replaces the index. Missing or unfamiliar
   * metadata cannot prove a path was absent. */
  private checkoutSizes(): Map<string, number> | undefined {
    if (!this.indexPath) {
      const found = git(this.repo.top, ["rev-parse", "--git-path", "index"]);
      if (!found.ok) return;
      this.indexPath = resolve(this.repo.top, found.stdout.trim());
    }
    const stamp = this.indexStamp();
    if (stamp === undefined) return;
    if (stamp === this.sizes?.stamp) return this.sizes.byPath;
    return this.parseSizes(stamp, git(this.repo.top, this.lsFilesArgs()));
  }

  /** `checkoutSizes` without blocking the event loop while git runs. */
  private async checkoutSizesAsync(): Promise<Map<string, number> | undefined> {
    if (!this.indexPath) {
      const found = await gitAsync(this.repo.top, ["rev-parse", "--git-path", "index"]);
      if (!found.ok) return;
      this.indexPath = resolve(this.repo.top, found.stdout.trim());
    }
    const stamp = this.indexStamp();
    if (stamp === undefined) return;
    if (stamp === this.sizes?.stamp) return this.sizes.byPath;
    return this.parseSizes(stamp, await gitAsync(this.repo.top, this.lsFilesArgs()));
  }

  private indexStamp(): string | undefined {
    const stat = statSync(this.indexPath!, { throwIfNoEntry: false, bigint: true });
    return stat && [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join("/");
  }

  private lsFilesArgs(): string[] {
    return ["--literal-pathspecs", "ls-files", "--debug", "-z", "--", relative(this.repo.top, this.cwd).split(sep).join("/") || "."];
  }

  private parseSizes(stamp: string, result: { ok: boolean; stdout: string }): Map<string, number> | undefined {
    if (!result.ok) return;
    const byPath = new Map<string, number>();
    const entry = /([^\0]+)\0  ctime:[^\n]*\n  mtime:[^\n]*\n  dev:[^\n]*\n  uid:[^\n]*\n  size: (\d+)\s+flags:[^\n]*\n/gy;
    // A partial index must never make a tracked file look newly created.
    let parsed = 0;
    for (const m of result.stdout.matchAll(entry)) {
      byPath.set(indexKey(m[1]!), Number(m[2]));
      parsed += m[0].length;
    }
    if (parsed !== result.stdout.length) return;
    this.sizes = { stamp, byPath };
    return byPath;
  }

  constructor(
    cwd: string,
    private readonly repo: GitRepo,
    private readonly store: CheckpointStore,
    private readonly journal?: (id: string, snapshot?: Snapshot) => void,
    /** How many untracked files a snapshot hashes (`UNTRACKED_CAP`). */
    private readonly untrackedCap = UNTRACKED_CAP,
  ) {
    this.cwd = resolve(cwd);
  }

  private statusArgs(): string[] {
    // Run from the top with the folder as pathspec, as `workspaceState` does, so only the folder's files are listed.
    const pathspec = relative(this.repo.top, this.cwd).split(sep).join("/") || ".";
    return ["--literal-pathspecs", "status", "--ignored=matching", "--porcelain=v2", "--branch", "--no-ahead-behind", "-z", "--untracked-files=all", "--", pathspec];
  }

  /**
   * What git lists in the folder now, each listed file hashed and its content
   * stored, so a change found after the command has its before-image in the store.
   * Undefined when git cannot say (the status failed). Blocks while git runs:
   * for the session's end and recovery. Calls use `snapshotAsync`.
   */
  snapshot(): Snapshot | undefined {
    const status = git(this.repo.top, this.statusArgs());
    if (!status.ok) return undefined;
    const listing = this.listing(status.stdout);
    for (const _ of listing.steps) { /* all at once */ }
    return { ...listing.snapshot, sizes: this.checkoutSizes() };
  }

  /** `snapshot` without blocking the event loop: git runs in the background, and the files are hashed in slices. */
  async snapshotAsync(): Promise<Snapshot | undefined> {
    const status = await gitAsync(this.repo.top, this.statusArgs());
    if (!status.ok) return undefined;
    const listing = this.listing(status.stdout);
    let slice = performance.now();
    for (const _ of listing.steps) {
      if (performance.now() - slice < SLICE_MS) continue;
      await new Promise((resolve) => setImmediate(resolve));
      slice = performance.now();
    }
    return { ...listing.snapshot, sizes: await this.checkoutSizesAsync() };
  }

  /**
   * Each file's content as last hashed, by its full path, with the lstat it had then
   * (`statKey`). A file whose lstat is unchanged is not read again. One modified
   * within `RACY_MS` of being read is never kept: a second write in the same clock
   * tick could leave its lstat unchanged (git's "racily clean" files).
   */
  private readonly hashed = new Map<string, { stat: string; kept: Listed; at: number }>();

  /** The snapshot of a status's output, filled in as `steps` is run through, one file a step. */
  private listing(stdout: string): { snapshot: Omit<Snapshot, "sizes">; steps: Generator<void> } {
    const files = new Map<string, Listed>();
    const head = /^# branch\.oid ([a-f0-9]{40,64})\0/.exec(stdout)?.[1] ?? null;
    const branch = /\0# branch\.head ([^\0]+)\0/.exec(stdout)?.[1] ?? "";
    const ignored = new Set<string>();
    const untracked = new Set<string>();
    const paths = statusPaths(stdout, ignored, untracked);
    const snapshot: Omit<Snapshot, "sizes"> = {
      head, branch, complete: true, files,
      ignored: process.platform === "win32" ? new Set([...ignored].map(indexKey)) : ignored,
    };
    const folders = new Map<string, boolean>();
    const scan = this;
    const visited = new Set<string>();
    function* steps(): Generator<void> {
      let untrackedSeen = 0;
      let unreadable = false;
      for (const path of paths) {
        visited.add(join(scan.repo.top, path));
        const full = join(scan.repo.top, path);
        if (!inside(scan.cwd, full)) continue;
        const shown = relative(scan.cwd, full).split(sep).join("/");
        if (files.has(shown) || snapshot.unscanned?.has(shown)) continue;
        // Past the cap, untracked files are listed as not scanned rather than all read and hashed.
        if (untracked.has(path) && ++untrackedSeen > scan.untrackedCap) {
          (snapshot.unscanned ??= new Set()).add(shown);
          continue;
        }
        const listed = scan.hashOf(full, shown, folders);
        if (listed === undefined) unreadable = true;
        else files.set(shown, listed);
        yield;
      }
      snapshot.complete = !unreadable && !snapshot.unscanned;
      if (!unreadable) snapshot.listed = true;
      // A file no longer listed is clean (or gone): its hash is read again if it is ever listed again.
      for (const full of scan.hashed.keys()) if (!visited.has(full)) scan.hashed.delete(full);
    }
    return { snapshot, steps: steps() };
  }

  /** A listed file as a snapshot holds it: hashed and stored, null when gone, undefined when it cannot be read as a regular file here. */
  private hashOf(full: string, shown: string, folders: Map<string, boolean>): Listed | undefined {
    const stat = regularStat(this.cwd, shown, folders);
    if (stat === false) return undefined;
    if (stat === undefined) {
      this.hashed.delete(full);
      return null;
    }
    if (!stat.isFile()) return undefined;
    const key = statKey(stat);
    const now = Date.now();
    const known = this.hashed.get(full);
    // A blob older than the checkpoints' grace could have been collected: kept again, not trusted.
    if (known && known.stat === key && now - known.at < REVERIFY_MS) return known.kept;
    const bytes = readOrNull(full);
    if (bytes === undefined) return undefined;
    if (bytes === null) return null;
    const kept = this.store.keep(bytes);
    if (now - Number(stat.mtimeMs) > RACY_MS) this.hashed.set(full, { stat: key, kept, at: now });
    else this.hashed.delete(full);
    return kept;
  }

  /** Null means absent. An unverified checkout must never be undone as a creation. */
  private atHead(before: Snapshot, fromTop: string): Listed | undefined {
    if (before.head === null) return null;
    if (!before.sizes) return;
    const size = before.sizes.get(indexKey(fromTop));
    // A staged deletion would already be in the dirty snapshot. For a complete
    // listing a path absent from both maps is new. Avoid two Git calls per file.
    // Files left unscanned are skipped by `diffSnapshots`, so a listing with only those missing still proves it.
    if (size === undefined) return before.complete || before.listed ? null : undefined;
    const object = before.head + ":" + fromTop;
    const bytes = gitBytes(this.repo.top, ["cat-file", "--filters", object]);
    if (!bytes) return;
    if (bytes.length === size) return this.store.keep(bytes);

    // Git can normalize a clean file either way. Only undo a uniform conversion
    // whose size and raw blob agree. A length alone cannot locate mixed endings.
    if (bytes.includes(0) || !isUtf8(bytes)) return;
    const raw = gitBytes(this.repo.top, ["cat-file", "blob", object]);
    if (!raw) return;
    const text = bytes.toString("utf8");
    if (raw.length === size && Buffer.from(text.replaceAll("\r\n", "\n")).equals(raw)) return this.store.keep(raw);
    if (size > bytes.length && !text.includes("\r") && raw.equals(bytes)) {
      const crlf = Buffer.from(text.replaceAll("\n", "\r\n"));
      if (crlf.length === size) return this.store.keep(crlf);
    }
    return;
  }

  /**
   * The changes between two snapshots: each candidate's unlisted side read
   * (before: HEAD's content at the first snapshot; after: the file as it is
   * now, which is HEAD's), and those whose content did not change dropped.
   */
  changes(before: Snapshot, after: Snapshot, by: "shell" | "job" = "shell"): FileChange[] {
    const changes: FileChange[] = [];
    for (const candidate of diffSnapshots(before, after)) {
      const fromTop = relative(this.repo.top, join(this.cwd, candidate.path)).split(sep).join("/");
      const ignored = candidate.before === undefined && previouslyIgnored(before.ignored, fromTop);
      const was = candidate.before !== undefined ? candidate.before
        : ignored ? undefined : this.atHead(before, fromTop);
      let now: Listed;
      if (candidate.after !== undefined) now = candidate.after;
      else {
        if (!regularPath(this.cwd, candidate.path)) continue;
        const bytes = readOrNull(join(this.cwd, candidate.path));
        if (bytes === undefined) continue;
        now = bytes === null ? null : this.store.keep(bytes);
      }
      if (was === undefined) {
        changes.push({
          path: candidate.path, before: null, after: hashOf(now), by, stored: false,
          beforeUnavailable: ignored ? "ignored" : "checkout",
        });
        continue;
      }
      if (hashOf(was) === hashOf(now)) continue;
      changes.push({
        path: candidate.path,
        before: hashOf(was),
        after: hashOf(now),
        by,
        stored: (was?.stored ?? true) && (now?.stored ?? true),
      });
    }
    return changes;
  }

  /**
   * The shell and job tools with their calls scanned: a snapshot before, the
   * call, a snapshot after, and the changes in the result's `details.changes`
   * (`by: "shell"` for a shell call, `"job"` for a job call). While a job runs,
   * a `job` call's before is the last snapshot taken (`since`), and a `shell`
   * call reports what changed since it, `by: "job"`, ahead of its own. A call
   * that fails (throws) keeps its changes for `takeFailed`. Any other tool is
   * returned as it is. `use_tool` calls the same tool object, so a tool
   * reached through the lookup is scanned too. The result's other details
   * (a shell call's `job`) pass through untouched.
   */
  wrap<T extends UndescribedTool<any>>(tool: T): T {
    if (tool.name !== "shell" && tool.name !== "job") return tool;
    const by = tool.name === "job" ? "job" : "shell";
    const execute = tool.execute;
    const scanned: UndescribedTool<any>["execute"] = async (id, args, signal, onUpdate) => {
      const since = this.since;
      // A job call starts from the last snapshot, so what a job wrote since is this call's to report.
      const before = by === "job" && since ? since : await this.snapshotAsync();
      if (by === "shell") this.journal?.(id, before);
      // A shell call while a job runs: what changed since the last snapshot was the job's.
      const between = by === "shell" && since && before ? this.changes(since, before, "job") : [];
      const changesNow = async () => {
        const now = await this.snapshotAsync();
        if (now && this.since !== undefined) this.since = now;
        return [...between, ...(before && now ? this.changes(before, now, by) : [])];
      };
      let result;
      try {
        result = await execute(id, args, signal, onUpdate);
      } catch (error) {
        const changes = await changesNow();
        if (changes.length > 0) this.failed.set(id, changes);
        throw error;
      }
      // Which jobs run: a shell call that left one running, a job call that found its job ended.
      const details = typeof result.details === "object" && result.details !== null ? (result.details as Record<string, unknown>) : {};
      if (typeof details.job === "number") {
        if (by === "shell" || details.running === true) this.running.add(details.job);
        else this.running.delete(details.job);
      }
      // Kept while a job runs (taken now by `changesNow`), dropped once none does.
      if (this.running.size > 0 && this.since === undefined) this.since = before ?? since;
      const changes = await changesNow();
      if (this.running.size === 0) this.since = undefined;
      if (changes.length === 0) return result;
      return { ...result, details: { ...details, changes } };
    };
    return { ...tool, execute: scanned };
  }

  /**
   * At the session's end, after its jobs were stopped: what changed since the
   * last snapshot while a job ran, `by: "job"`, once. Empty when no job ran
   * since the last call. The runner records it with no `toolCallId`.
   */
  finish(): FileChange[] {
    const since = this.since;
    this.since = undefined;
    this.running.clear();
    if (!since) return [];
    const now = this.snapshot();
    return now ? this.changes(since, now, "job") : [];
  }

  /** The changes of the failed call `toolCallId`, once; empty when it had none. */
  takeFailed(toolCallId: string): FileChange[] {
    const changes = this.failed.get(toolCallId) ?? [];
    this.failed.delete(toolCallId);
    return changes;
  }
}

/** A session's shell and job tools scanned in a git repository (`ShellScan.wrap`); outside git, as they are. */
export function scanShellTools<T extends UndescribedTool<any>>(tools: T[], scan: ShellScan | undefined): T[] {
  return scan ? tools.map((tool) => scan.wrap(tool)) : tools;
}
