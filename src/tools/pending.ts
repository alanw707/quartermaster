import type { AgentTool } from "@mariozechner/pi-agent-core";
import { Type } from "@mariozechner/pi-ai";

/**
 * Tools that are part of the fixed set (ADR-0006) but not built yet. Their
 * definitions are sent so the set never changes; calling one returns an error
 * result. Ticket 04 replaces each with a real tool of the same name.
 */
function pending(tool: Omit<AgentTool<any>, "execute">): AgentTool<any> {
  return {
    ...tool,
    async execute() {
      throw new Error(`The ${tool.name} tool is not available in this version of Quartermaster.`);
    },
  };
}

export const writeTool = () =>
  pending({
    name: "write",
    label: "Write",
    description: "Create a file in the session's folder, or replace its whole content.",
    parameters: Type.Object({
      path: Type.String({ description: "Path of the file, relative to the session's folder." }),
      content: Type.String({ description: "The full content of the file." }),
    }),
  });

export const editTool = () =>
  pending({
    name: "edit",
    label: "Edit",
    description: "Replace one piece of text in an existing file in the session's folder.",
    parameters: Type.Object({
      path: Type.String({ description: "Path of the file, relative to the session's folder." }),
      oldText: Type.String({ description: "The exact text to replace. It must occur once in the file." }),
      newText: Type.String({ description: "The text to put in its place." }),
    }),
  });

export const shellTool = () =>
  pending({
    name: "shell",
    label: "Shell",
    description: "Run a command in PowerShell in the session's folder and return its output and exit code.",
    parameters: Type.Object({
      command: Type.String({ description: "The PowerShell command to run." }),
    }),
  });
