import type { AgentTool } from "@mariozechner/pi-agent-core";
import { Type } from "@mariozechner/pi-ai";
import { readFileSync, writeFileSync } from "node:fs";
import { resolveInFolder, type ToolContext } from "./context.ts";

const parameters = Type.Object({
  path: Type.String({ description: "Path of the file, relative to the session's folder." }),
  oldText: Type.String({ description: "The exact text to replace. It must occur once in the file." }),
  newText: Type.String({ description: "The text to put in its place." }),
});

export function editTool(context: ToolContext): AgentTool<typeof parameters> {
  return {
    name: "edit",
    label: "Edit",
    description: "Replace one piece of text in an existing file in the session's folder.",
    parameters,
    async execute(_id, { path, oldText, newText }) {
      const full = resolveInFolder(context, path);
      let before: string;
      try {
        before = readFileSync(full, "utf8");
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT") throw new Error(`File not found: ${path}. The edit tool changes existing files; use write to create one.`);
        if (code === "EISDIR") throw new Error(`Not a file but a folder: ${path}`);
        throw new Error(`Could not read ${path}: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (oldText.length === 0) throw new Error("oldText is empty. Give the exact text to replace.");
      const at = before.indexOf(oldText);
      if (at < 0) {
        throw new Error(`The text to replace was not found in ${path}. The file was not changed. The text must match exactly, including whitespace and line endings.`);
      }
      const count = before.split(oldText).length - 1;
      if (count > 1) {
        throw new Error(`The text to replace occurs ${count} times in ${path}. The file was not changed. Give more of the surrounding text so that it occurs once.`);
      }
      // Sliced, not String.replace, so "$&" and the like in newText stay literal.
      writeFileSync(full, before.slice(0, at) + newText + before.slice(at + oldText.length), "utf8");
      return { content: [{ type: "text", text: `Edited ${path}: replaced ${oldText.length} characters with ${newText.length}.` }], details: {} };
    },
  };
}
