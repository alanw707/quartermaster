import type { AgentTool } from "@mariozechner/pi-agent-core";
import type { OutputStore } from "../context/output-store.ts";
import { TOOL_NAMES, type ToolName } from "../settings.ts";
import type { ToolContext, UndescribedTool } from "./context.ts";
import { editTool } from "./edit.ts";
import { fileTool } from "./file.ts";
import { isFileOp } from "./file-op.ts";
import { findTool } from "./find.ts";
import { grepTool } from "./grep.ts";
import { jobTool, type Jobs } from "./job.ts";
import { lsTool } from "./ls.ts";
import { memoryGetTool, memorySearchTool, type MemoryHost } from "./memory.ts";
import { readTool } from "./read.ts";
import { resultSearchTool } from "./result-search.ts";
import { shellTool, type ShellChoice } from "./shell.ts";
import { writeTool } from "./write.ts";

export { capResult, DEFAULT_TOOL_OUTPUT_CAP } from "./cap.ts";
export type { ReadOnly, ToolContext, UndescribedTool } from "./context.ts";
export { readOnlyCall } from "./context.ts";
export { chooseShell, GIT_BASH_NOT_FOUND, shellProgram, type ShellChoice } from "./shell.ts";
export { findGitBash } from "./git-bash.ts";
export type { MemoryHost } from "./memory.ts";
export { Jobs } from "./job.ts";
export { Gitignore, matchRules, parseGitignore, type GitignoreRule } from "./gitignore.ts";
export { globMatcher, globStart, walkFolder, type WalkEntry, type WalkOptions } from "./walk.ts";

/**
 * What chooses a session's tools: which are on (the `tools` setting), the shell the shell tool runs,
 * and the session's memory when it has any: without it the memory tools are not sent (ADR-0016).
 */
export type ToolChoices = {
  on: Record<ToolName, boolean>;
  shell: ShellChoice;
  memory?: MemoryHost;
  /** The session's jobs, when it has the `job` tool (milestone seven): sent with the shell tool, right after the built-ins. */
  jobs?: Jobs;
  /**
   * The session's Output Store, when it has `result_search` (milestone 7B; `tools.result_search`, off by
   * default): sent right after `job`. A function, as the store is opened when a result is first stored.
   */
  outputs?: () => OutputStore;
  previousOutputSession?: string;
  /**
   * `file` (milestone 7B, ticket 05; `tools.interface: "file"`): one `file` tool in place of `read`, `write`
   * and `edit`, where `read` was, offering the ops of those three that are on. Otherwise the three, as ever.
   */
  fileTool?: boolean;
};

/**
 * The session's tools, before their descriptions: every built-in tool the
 * `tools` setting leaves on, in the order of `TOOL_NAMES`. The set and its
 * order are fixed when the session starts and never change during it
 * (ADR-0006): the definitions sit at the front of every request, so any
 * change would discard the prompt cache.
 */
export function undescribedTools(context: ToolContext, choices: ToolChoices): UndescribedTool<any>[] {
  const make: Record<ToolName, () => UndescribedTool<any>> = {
    read: () => readTool(context),
    write: () => writeTool(context),
    edit: () => editTool(context),
    shell: () => shellTool(context, choices.shell, {}, choices.jobs),
    grep: () => grepTool(context),
    find: () => findTool(context),
    ls: () => lsTool(context),
  };
  // The memory tools are core (ADR-0015): sent after the built-ins, whatever `tools` says, in a session given memory (ADR-0016).
  const memory = choices.memory ? [memorySearchTool(choices.memory), memoryGetTool(choices.memory)] : [];
  // A timed-out command's job is asked after with `job`, so it goes where the shell tool goes.
  const job = choices.jobs && choices.on.shell ? [jobTool(choices.jobs)] : [];
  const resultSearch = choices.outputs ? [resultSearchTool(context, choices.outputs, choices.previousOutputSession)] : [];
  const builtins = TOOL_NAMES.filter((name) => choices.on[name]).map((name) => make[name]());
  if (choices.fileTool) {
    const ops = Object.fromEntries(builtins.filter((tool) => isFileOp(tool.name)).map((tool) => [tool.name, tool]));
    const first = builtins.findIndex((tool) => isFileOp(tool.name));
    const rest = builtins.filter((tool) => !isFileOp(tool.name));
    if (first >= 0) rest.splice(first, 0, fileTool(ops));
    return [...rest, ...job, ...resultSearch, ...memory];
  }
  return [...builtins, ...job, ...resultSearch, ...memory];
}

/** The tools with their descriptions, from `describe(name)`: the session's `tools/<name>.md` (prompts.ts). */
export function describeTools(tools: UndescribedTool<any>[], describe: (name: string) => string, compactHints = false): AgentTool<any>[] {
  return tools.map((tool) => {
    const description = describe(tool.name);
    const hints = compactHints && evidenceHints[tool.name];
    if (!hints) return { ...tool, description };
    // Copy only the annotated fields. Keep types, validation and the shared schema intact.
    const properties = { ...tool.parameters.properties };
    for (const [key, hint] of Object.entries(hints)) {
      if (!properties[key]) continue;
      const field = { ...properties[key] };
      if (hint) field.description = hint;
      else delete field.description;
      properties[key] = field;
    }
    return { ...tool, description, parameters: { ...tool.parameters, properties } };
  });
}

// Empty hints remove redundant prose where the field name supplies the meaning.
const evidenceHints: Record<string, Record<string, string>> = {
  read: { path: "Workspace relative", offset: "First line (1-based)", limit: "Line count" },
  write: { path: "Workspace relative", content: "" },
  edit: { path: "Workspace relative", oldText: "Exact, unique match", newText: "" },
  shell: { command: "", summary: "Always give: what it does, for the developer, in 3 to 8 plain words", timeout: "Seconds, default 120, max 3600", head: "First N lines", tail: "Last N lines. Full log stored for grep." },
  grep: { path: "File or directory (default cwd)", context: "Surrounding lines", glob: "" },
  find: { pattern: "Glob", path: "Default cwd" },
  ls: { path: "Default cwd" },
  job: { id: "", wait: "Seconds", stop: "" },
  memory_get: { id: "" },
};

/** `undescribedTools` and `describeTools` in one. */
export function createTools(context: ToolContext, choices: ToolChoices, describe: (name: string) => string): AgentTool<any>[] {
  return describeTools(undescribedTools(context, choices), describe);
}

/** The part of each tool that is sent to the model, for the session record. */
export function toolDefinitions(tools: AgentTool<any>[]) {
  return tools.map(({ name, description, parameters }) => ({ name, description, parameters }));
}
