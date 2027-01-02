import type { AgentTool } from "@mariozechner/pi-agent-core";
import type { TSchema } from "@mariozechner/pi-ai";
import { realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { DEFAULT_TOOL_OUTPUT_CAP } from "./cap.ts";
import type { SessionFiles } from "../checkpoints/change.ts";

/**
 * A tool as its module builds it: everything but the description, which
 * comes from the prompt file `tools/<name>.md` (ADR-0012). Parameter
 * descriptions stay in code, with the parameters. `readOnly` says whether its calls change nothing.
 */
export type UndescribedTool<P extends TSchema> = Omit<AgentTool<P> & { readOnly?: ReadOnly }, "description">;

/**
 * Whether a tool changes nothing, so the permission check lets its calls through unasked (recorded
 * `read_only`): always, or by the call's arguments (a `file` read, a browser snapshot). A tool that
 * does not say is asked about, so a new tool is never let through by oversight.
 */
export type ReadOnly = boolean | ((args: unknown) => boolean);

/** Whether `tool` declares this call read-only. */
export function readOnlyCall(tool: { readOnly?: ReadOnly } | undefined, args: unknown): boolean {
  const flag = tool?.readOnly;
  return typeof flag === "function" ? flag(args) === true : flag === true;
}

/** What every tool is given when the session's tool set is built. */
export type ToolContext = {
  /** The session's folder. Tools work inside it. */
  cwd: string;
  /** Characters of one tool result let through to the model. The search tools stop collecting there. */
  outputCap?: number;
  /** Whether the search tools skip what `.gitignore` files ignore. On unless turned off. `.git/` is always skipped. */
  gitignore?: boolean;
  /**
   * Folders outside the session's folder that `read` and the search tools may
   * read inside: each skill's folder (ticket 06) and the session's stored
   * outputs (milestone seven). Fixed at start, as the tool set is. Nothing
   * writes there: `write` and `edit` stay inside the session's folder.
   */
  readRoots?: readonly string[];
  takeOutside?: (id: string, tool: string, path: string) => boolean;
  excludePath?: (full: string) => boolean;
  /**
   * The session's skills as they stand (issue #101), for a `read` of `skill:<name>`: the name is resolved to
   * that skill's folder, and the file read there under the same limits as any path inside a read root.
   */
  skills?: () => readonly { name: string; folder: string; commandOnly: boolean }[];
  /**
   * Where `write` and `edit` checkpoint their changes, and what the stale-file guard
   * remembers (milestone eight). A session always gives it; a tool made without it changes files unchecked.
   */
  checkpoints?: SessionFiles;
};

export function outputCapOf(context: ToolContext): number {
  return context.outputCap ?? DEFAULT_TOOL_OUTPUT_CAP;
}

/** Whether `full` is the folder `root` or inside it. */
export function inside(root: string, full: string): boolean {
  const fromFolder = relative(root, full);
  return !(fromFolder === ".." || fromFolder.startsWith(".." + sep) || fromFolder.startsWith("../") || isAbsolute(fromFolder));
}

/** Workspace membership alone must not grant access to an excluded project skill. */
export function skillExclusion(roots: string[], skills: () => readonly { folder: string }[]) {
  const folders = [...new Set([...roots, ...roots.map(realOrNearest)])];
  return (full: string) => folders.some(root => inside(root, full)) &&
    !skills().some(skill => inside(skill.folder, full) || inside(full, skill.folder));
}

/** A one-call exception can supply only the exact, unchanged target to read or ls. */
export function forSingleRead(context: ToolContext, id: string, tool: string, path?: string): ToolContext {
  if (!path || !context.takeOutside) return context;
  const full = resolve(context.cwd, path);
  if (!context.takeOutside(id, tool, full) || realOrNearest(full) !== full || context.excludePath?.(full)) return context;
  return { ...context, readRoots: [...(context.readRoots ?? []), full] };
}

/** The real path of `full`, or of the nearest folder above it that exists, with the rest joined on. */
export function realOrNearest(full: string): string {
  let at = full;
  for (;;) {
    try {
      return resolve(realpathSync.native(at), relative(at, full));
    } catch {
      const up = dirname(at);
      if (up === at) return full;
      at = up;
    }
  }
}

/**
 * Resolve a path the model gave against the session's folder. Throws when it
 * leads outside: through `..`, as an absolute path elsewhere, or through a
 * link (symlink or junction) that points outside.
 */
export function resolveInFolder(context: ToolContext, path: string): string {
  const full = resolve(context.cwd, path);
  if (!inside(context.cwd, full)) {
    throw new Error(`${path} is outside the session's folder.`);
  }
  const real = realOrNearest(full);
  if (context.excludePath?.(full) || context.excludePath?.(real)) throw new Error(`${path} is outside this agent's skills.`);
  if (!inside(realOrNearest(resolve(context.cwd)), real)) {
    throw new Error(`${path} is outside the session's folder: it leads out through a link.`);
  }
  return full;
}

/**
 * Resolve a path the model gave to `read`: inside the session's folder, as
 * `resolveInFolder` does, or else inside one of `readRoots`, checked the
 * same way (no `..` or link leading out of it). Throws the session folder's
 * refusal when it is in neither.
 */
export function resolveForRead(context: ToolContext, path: string): string {
  try {
    return resolveInFolder(context, path);
  } catch (refusal) {
    const full = resolve(context.cwd, path);
    for (const root of context.readRoots ?? []) {
      if (inside(root, full) && inside(realOrNearest(resolve(root)), realOrNearest(full))) return full;
    }
    throw refusal;
  }
}

/**
 * Where a search starts: a path the model gave (default the whole folder),
 * confined to the session's folder and its `readRoots`. Throws a tool error
 * when it is outside or not there.
 */
export function searchStart(context: ToolContext, path: string | undefined): { full: string; shown: string; kind: "file" | "folder" } {
  const given = path === undefined || path.trim() === "" ? "." : path;
  const full = resolveForRead(context, given);
  let stats;
  try {
    stats = statSync(full);
  } catch {
    throw new Error(`Not found: ${given}`);
  }
  return { full, shown: shownPath(context, full), kind: stats.isDirectory() ? "folder" : "file" };
}

/** A path as the tools show it: inside the session's folder, relative with `/` ("." for the folder itself); elsewhere (a read root), in full. */
export function shownPath(context: ToolContext, full: string): string {
  if (!inside(context.cwd, full)) return full;
  const rel = relative(context.cwd, full).split(sep).join("/");
  return rel === "" ? "." : rel;
}
