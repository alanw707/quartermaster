import type { AgentTool } from "@mariozechner/pi-agent-core";
import { TOOL_NAMES, type ToolName } from "../settings.ts";
import type { ToolContext } from "./context.ts";
import { editTool } from "./edit.ts";
import { findTool } from "./find.ts";
import { grepTool } from "./grep.ts";
import { lsTool } from "./ls.ts";
import { readTool } from "./read.ts";
import { shellTool, type ShellChoice } from "./shell.ts";
import { writeTool } from "./write.ts";

export { capResult, DEFAULT_TOOL_OUTPUT_CAP } from "./cap.ts";
export type { ToolContext } from "./context.ts";
export { chooseShell, GIT_BASH_NOT_FOUND, shellProgram, type ShellChoice } from "./shell.ts";
export { findGitBash } from "./git-bash.ts";
export { Gitignore, matchRules, parseGitignore, type GitignoreRule } from "./gitignore.ts";
export { globMatcher, walkFolder, type WalkEntry, type WalkOptions } from "./walk.ts";

/**
 * The session's tools: every built-in tool the `tools` setting leaves on, in
 * the order of `TOOL_NAMES`. The set and its order are fixed when the session
 * starts and never change during it (ADR-0006): the definitions sit at the
 * front of every request, so any change would discard the prompt cache.
 */
export function createTools(context: ToolContext, choices: { on: Record<ToolName, boolean>; shell: ShellChoice }): AgentTool<any>[] {
  const make: Record<ToolName, () => AgentTool<any>> = {
    read: () => readTool(context),
    write: () => writeTool(context),
    edit: () => editTool(context),
    shell: () => shellTool(context, choices.shell),
    grep: () => grepTool(context),
    find: () => findTool(context),
    ls: () => lsTool(context),
  };
  return TOOL_NAMES.filter((name) => choices.on[name]).map((name) => make[name]());
}

/** The part of each tool that is sent to the model, for the session record. */
export function toolDefinitions(tools: AgentTool<any>[]) {
  return tools.map(({ name, description, parameters }) => ({ name, description, parameters }));
}
