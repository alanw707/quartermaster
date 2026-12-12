import { readFileSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import type { SessionEvent } from "../record.ts";
import type { FileChange } from "./change.ts";
import type { GitRepo } from "./git.ts";
import { callOf, type SeenFiles } from "./seen.ts";
import { sha256, type CheckpointStore } from "./store.ts";

/**
 * After a crash (milestone eight, ticket 09): a `write` or `edit` call that
 * has a `tool_call` but no `tool_result` may or may not have changed its file.
 * Those tools record nothing before they finish, but they store the before and
 * after contents before they replace the file, and the call's arguments are in
 * its `tool_call` event. So at recovery the call is reconciled from what can be
 * known:
 *
 * - **before**: the content the call found. The stale-file guard let it change
 *   an existing file only when the file was as the session last saw it, so
 *   before is the guard's hash for the file (`SeenFiles`, rebuilt from the
 *   record); for a file the session never saw, the last image the record knows
 *   (the session's last `file_changed` after, else the last `workspace` dirty
 *   file, else HEAD's content), and null (a new file) when there is none.
 * - **after**: for `write`, its `content` argument; for `edit`, `oldText`
 *   replaced by `newText` in the before content, as the tool does, when that
 *   content can be read (from the store, or HEAD's).
 *
 * The file's current hash then decides: equal to after, the call's change
 * happened and is recorded as `file_changed { …, recovered: true }`; equal to
 * before (or the last known image), nothing happened and nothing is recorded;
 * anything else, something changed the file, and the change is recorded from
 * before to the file as it is now (its content stored), marked `recovered`, so
 * the Changes tab shows it and a restore can undo it.
 *
 * `shell` calls are not reconciled: the scan's snapshot before the command is
 * kept in memory only, so after a crash nothing says reliably what the folder
 * was before it. A change a cut-off command made shows as the developer's.
 */

/** A recorded call as reconciliation reads it. */
type Call = { toolCallId: string; name: string; args: Record<string, unknown> };

/** A path as the tools show it: relative to the session's folder, with `/`; compared without case on Windows. */
const key = (path: string) => {
  const shown = path.replaceAll("\\", "/").replace(/^\.\//, "");
  return process.platform === "win32" ? shown.toLowerCase() : shown;
};

/**
 * The last image a record knows of a file (by its shown path): the hash a later
 * `file_changed` left it at, or the last `workspace` event's dirty hash, or
 * undefined when the record says nothing (the file was clean: HEAD's content).
 * A `workspace` event starts afresh: it is the folder as found at that point. Pure.
 */
export function lastImage(events: readonly SessionEvent[], path: string): string | null | undefined {
  const wanted = key(path);
  let image: string | null | undefined;
  for (const event of events) {
    if (event.type === "workspace") {
      image = undefined;
      const dirty = (Array.isArray(event.dirty) ? event.dirty : []) as { path?: unknown; sha256?: unknown }[];
      const file = dirty.find((one) => typeof one?.path === "string" && key(one.path) === wanted);
      if (file) image = typeof file.sha256 === "string" ? file.sha256 : null;
    } else if (event.type === "file_changed" && typeof event.path === "string" && key(event.path) === wanted) {
      image = typeof event.after === "string" ? event.after : null;
    }
  }
  return image;
}

/** The HEAD the record last names: the last `head_moved`'s `to`, or the last `workspace` event's HEAD. */
function lastHead(events: readonly SessionEvent[]): string | null {
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]!;
    if (event.type === "head_moved" && typeof event.to === "string") return event.to;
    if (event.type === "workspace") {
      const head = (event.git as { head?: unknown } | undefined)?.head;
      return typeof head === "string" ? head : null;
    }
  }
  return null;
}

/** A file's content at `head`, as a checkout writes it; undefined when git has none. */
function atHead(repo: GitRepo, cwd: string, head: string, path: string): Buffer | undefined {
  const fromTop = relative(repo.top, resolve(cwd, path)).split(sep).join("/");
  for (const args of [["cat-file", "--filters", `${head}:${fromTop}`], ["cat-file", "blob", `${head}:${fromTop}`]]) {
    try {
      const run = Bun.spawnSync(["git", ...args], {
        cwd: repo.top,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" },
      });
      if (run.exitCode === 0) return Buffer.from(run.stdout);
    } catch {
      // No git: nothing at HEAD.
    }
  }
  return undefined;
}

/** What a reconciliation needs of the session. */
export type ReconcileContext = {
  cwd: string;
  store: CheckpointStore;
  seen: SeenFiles;
  repo?: GitRepo;
};

/** The `write`/`edit` call `toolCallId` as its `tool_call` event recorded it (a `use_tool` call as the tool it called); undefined for any other. */
function recordedCall(events: readonly SessionEvent[], toolCallId: string): Call | undefined {
  const event = events.find((one) => one.type === "tool_call" && one.toolCallId === toolCallId);
  if (!event) return undefined;
  const call = callOf(String(event.name), event.inner, event.arguments);
  if (call.name !== "write" && call.name !== "edit") return undefined;
  if (typeof call.args !== "object" || call.args === null) return undefined;
  return { toolCallId, name: call.name, args: call.args as Record<string, unknown> };
}

/**
 * The change a cut-off `write` or `edit` call is found to have made, marked
 * `recovered`, or undefined when it made none (or is not such a call, never
 * started, or its file cannot be read). Stores the contents the change needs
 * to be restored. Does not record anything: the caller records it as `file_changed`.
 */
export function reconcileCall(events: readonly SessionEvent[], toolCallId: string, context: ReconcileContext): (FileChange & { recovered: true }) | undefined {
  const call = recordedCall(events, toolCallId);
  if (!call || typeof call.args.path !== "string") return undefined;
  const full = resolve(context.cwd, call.args.path);
  const shown = relative(resolve(context.cwd), full).split(sep).join("/") || ".";
  if (shown.startsWith("..")) return undefined;

  let current: Buffer | null;
  try {
    current = readFileSync(full);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return undefined;
    current = null;
  }
  const currentHash = current === null ? null : sha256(current);

  // The content the call found, and the hashes that mean "nothing happened".
  const known = lastImage(events, shown);
  const head = context.repo ? lastHead(events) : null;
  const headBytes = known === undefined && head !== null && context.repo ? atHead(context.repo, context.cwd, head, shown) : undefined;
  const lastKnown: string | null | undefined = known !== undefined ? known : headBytes !== undefined ? sha256(headBytes) : undefined;
  const seen = context.seen.get(full);
  const before: string | null = seen ?? lastKnown ?? null;
  const unchanged = new Set<string | null>([before, ...(lastKnown !== undefined ? [lastKnown] : [])]);

  /** The before content: from the store, or HEAD's when it hashes the same (then stored). */
  const beforeBytes = (): Buffer | undefined => {
    if (before === null) return undefined;
    const stored = context.store.get(before);
    if (stored) return stored;
    if (headBytes && sha256(headBytes) === before) {
      context.store.keep(headBytes);
      return headBytes;
    }
    return undefined;
  };

  let afterContent: string | undefined;
  if (call.name === "write" && typeof call.args.content === "string") afterContent = call.args.content;
  if (call.name === "edit" && typeof call.args.oldText === "string" && typeof call.args.newText === "string" && call.args.oldText !== "") {
    const text = beforeBytes()?.toString("utf8");
    const at = text?.indexOf(call.args.oldText) ?? -1;
    if (text !== undefined && at >= 0 && text.split(call.args.oldText).length === 2) {
      afterContent = text.slice(0, at) + call.args.newText + text.slice(at + call.args.oldText.length);
    }
  }
  const afterHash = afterContent === undefined ? undefined : sha256(afterContent);

  if (afterHash !== undefined && currentHash === afterHash) {
    // The call's change happened: its contents were stored before the file was replaced; make sure.
    if (current !== null) context.store.keep(current);
    beforeBytes();
  } else if (unchanged.has(currentHash)) {
    return undefined;
  } else {
    // Something else changed the file: recorded as found.
    if (current !== null) context.store.keep(current);
    beforeBytes();
  }
  const isStored = (hash: string | null) => hash === null || context.store.has(hash);
  return {
    path: shown,
    before,
    after: currentHash,
    by: call.name as "write" | "edit",
    stored: isStored(before) && isStored(currentHash),
    recovered: true,
  };
}
