import type { AgentTool } from "@mariozechner/pi-agent-core";
import type { TSchema } from "@mariozechner/pi-ai";
import { realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { DEFAULT_TOOL_OUTPUT_CAP } from "./cap.ts";

/**
 * A tool as its module builds it: everything but the description, which
 * comes from the prompt file `tools/<name>.md` (ADR-0012). Parameter
 * descriptions stay in code, with the parameters.
 */
export type UndescribedTool<P extends TSchema> = Omit<AgentTool<P>, "description">;

/** What every tool is given when the session's tool set is built. */
export type ToolContext = {
  /** The session's folder. Tools work inside it. */
  cwd: string;
  /** Characters of one tool result let through to the model. The search tools stop collecting there. */
  outputCap?: number;
  /** Whether the search tools skip what `.gitignore` files ignore. On unless turned off. `.git/` is always skipped. */
  gitignore?: boolean;
};

export function outputCapOf(context: ToolContext): number {
  return context.outputCap ?? DEFAULT_TOOL_OUTPUT_CAP;
}

/** Whether `full` is the folder `root` or inside it. */
function inside(root: string, full: string): boolean {
  const fromFolder = relative(root, full);
  return !(fromFolder === ".." || fromFolder.startsWith(".." + sep) || fromFolder.startsWith("../") || isAbsolute(fromFolder));
}

/** The real path of `full`, or of the nearest folder above it that exists, with the rest joined on. */
function realOrNearest(full: string): string {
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
  if (!inside(realOrNearest(resolve(context.cwd)), realOrNearest(full))) {
    throw new Error(`${path} is outside the session's folder: it leads out through a link.`);
  }
  return full;
}

/**
 * Where a search starts: a path the model gave (default the whole folder),
 * confined to the session's folder. Throws a tool error when it is outside
 * or not there.
 */
export function searchStart(context: ToolContext, path: string | undefined): { full: string; shown: string; kind: "file" | "folder" } {
  const given = path === undefined || path.trim() === "" ? "." : path;
  const full = resolveInFolder(context, given);
  let stats;
  try {
    stats = statSync(full);
  } catch {
    throw new Error(`Not found: ${given}`);
  }
  return { full, shown: shownPath(context, full), kind: stats.isDirectory() ? "folder" : "file" };
}

/** A path inside the session's folder as the tools show it: relative, with `/`; "." for the folder itself. */
export function shownPath(context: ToolContext, full: string): string {
  const rel = relative(context.cwd, full).split(sep).join("/");
  return rel === "" ? "." : rel;
}
