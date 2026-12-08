import type { AgentTool } from "@mariozechner/pi-agent-core";
import { Type } from "@mariozechner/pi-ai";
import { readFileSync } from "node:fs";
import { resolveInFolder, type ToolContext } from "./context.ts";

const parameters = Type.Object({
  path: Type.String({ description: "Path of the file, relative to the session's folder." }),
});

export function readTool(context: ToolContext): AgentTool<typeof parameters> {
  return {
    name: "read",
    label: "Read",
    description: "Read a text file in the session's folder and return its content.",
    parameters,
    async execute(_id, { path }) {
      const full = resolveInFolder(context, path);
      let text: string;
      try {
        text = readFileSync(full, "utf8");
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT") throw new Error(`File not found: ${path}`);
        if (code === "EISDIR") throw new Error(`Not a file but a folder: ${path}`);
        throw new Error(`Could not read ${path}: ${error instanceof Error ? error.message : String(error)}`);
      }
      return { content: [{ type: "text", text }], details: {} };
    },
  };
}
