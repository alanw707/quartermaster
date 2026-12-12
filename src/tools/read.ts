import { Type } from "@mariozechner/pi-ai";
import { readFileSync } from "node:fs";
import { resolveForRead, type ToolContext, type UndescribedTool } from "./context.ts";
import { sha256 } from "../checkpoints/store.ts";

const parameters = Type.Object({
  path: Type.String({ description: "Path of the file, relative to the session's folder." }),
});

export function readTool(context: ToolContext): UndescribedTool<typeof parameters> {
  return {
    name: "read",
    label: "Read",
    parameters,
    async execute(_id, { path }) {
      // Inside the session's folder, or inside a skill's folder (ticket 06).
      const full = resolveForRead(context, path);
      let text: string;
      try {
        text = readFileSync(full, "utf8");
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT") throw new Error(`File not found: ${path}`);
        if (code === "EISDIR") throw new Error(`Not a file but a folder: ${path}`);
        throw new Error(`Could not read ${path}: ${error instanceof Error ? error.message : String(error)}`);
      }
      // `fileSha256`: the whole file as the session saw it, for the stale-file guard (milestone eight).
      return { content: [{ type: "text", text }], details: { fileSha256: sha256(text) } };
    },
  };
}
