import type { AgentTool } from "@mariozechner/pi-agent-core";
import type { TSchema } from "@mariozechner/pi-ai";
import { isAbsolute, relative, resolve } from "node:path";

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
};

/** Resolve a path the model gave against the session's folder. Throws when it leads outside. */
export function resolveInFolder(context: ToolContext, path: string): string {
  const full = resolve(context.cwd, path);
  const fromFolder = relative(context.cwd, full);
  if (fromFolder.startsWith("..") || isAbsolute(fromFolder)) {
    throw new Error(`${path} is outside the session's folder.`);
  }
  return full;
}
