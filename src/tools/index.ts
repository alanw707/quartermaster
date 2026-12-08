import type { AgentTool } from "@mariozechner/pi-agent-core";
import type { ToolContext } from "./context.ts";
import { editTool } from "./edit.ts";
import { readTool } from "./read.ts";
import { shellTool } from "./shell.ts";
import { writeTool } from "./write.ts";

export { capResult, DEFAULT_TOOL_OUTPUT_CAP } from "./cap.ts";
export type { ToolContext } from "./context.ts";
export { shellProgram } from "./shell.ts";

/**
 * The session's tools. The set and its order are fixed when the session
 * starts and never change during it (ADR-0006): the definitions sit at the
 * front of every request, so any change would discard the prompt cache.
 */
export function createTools(context: ToolContext): AgentTool<any>[] {
  return [readTool(context), writeTool(context), editTool(context), shellTool(context)];
}

/** The part of each tool that is sent to the model, for the session record. */
export function toolDefinitions(tools: AgentTool<any>[]) {
  return tools.map(({ name, description, parameters }) => ({ name, description, parameters }));
}
