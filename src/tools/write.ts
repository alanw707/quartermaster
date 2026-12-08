import type { AgentTool } from "@mariozechner/pi-agent-core";
import { Type } from "@mariozechner/pi-ai";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { resolveInFolder, type ToolContext } from "./context.ts";

const parameters = Type.Object({
  path: Type.String({ description: "Path of the file, relative to the session's folder." }),
  content: Type.String({ description: "The full content of the file." }),
});

export function writeTool(context: ToolContext): AgentTool<typeof parameters> {
  return {
    name: "write",
    label: "Write",
    description: "Create a file in the session's folder, or replace its whole content.",
    parameters,
    async execute(_id, { path, content }) {
      const full = resolveInFolder(context, path);
      const existed = existsSync(full);
      try {
        mkdirSync(dirname(full), { recursive: true });
        writeFileSync(full, content, "utf8");
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "EISDIR") throw new Error(`Not a file but a folder: ${path}`);
        throw new Error(`Could not write ${path}: ${error instanceof Error ? error.message : String(error)}`);
      }
      const text = `${existed ? "Replaced" : "Created"} ${path} (${content.length} characters).`;
      return { content: [{ type: "text", text }], details: { created: !existed } };
    },
  };
}
