import { Type } from "@mariozechner/pi-ai";
import { readFileSync } from "node:fs";
import { changeFile } from "../checkpoints/change.ts";
import { resolveInFolder, shownPath, type ToolContext, type UndescribedTool } from "./context.ts";

const parameters = Type.Object({
  path: Type.String({ description: "Path of the file, relative to the session's folder." }),
  content: Type.String({ description: "The full content of the file." }),
});

/** What a file holds now, or null when there is no file; throws a tool error for a folder or a file that cannot be read. */
export function currentBytes(full: string, path: string): Buffer | null {
  try {
    return readFileSync(full);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return null;
    if (code === "EISDIR") throw new Error(`Not a file but a folder: ${path}`);
    throw new Error(`Could not read ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export function writeTool(context: ToolContext): UndescribedTool<typeof parameters> {
  return {
    name: "write",
    label: "Write",
    parameters,
    async execute(_id, { path, content }) {
      const full = resolveInFolder(context, path);
      const before = currentBytes(full, path);
      // The stale-file guard (milestone eight): an existing file must be as this session last saw it.
      context.checkpoints?.seen?.check(full, path, before);
      let change;
      try {
        // Checkpointed (milestone eight): both contents stored, then the file replaced atomically.
        change = changeFile(context.checkpoints, full, shownPath(context, full), before, content, "write");
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "EISDIR") throw new Error(`Not a file but a folder: ${path}`);
        throw new Error(`Could not write ${path}: ${error instanceof Error ? error.message : String(error)}`);
      }
      const text = `${before !== null ? "Replaced" : "Created"} ${path} (${content.length} characters).`;
      // `fileSha256`: the file as this session last saw it, for the stale-file guard; `change`: recorded as `file_changed`.
      return { content: [{ type: "text", text }], details: { created: before === null, fileSha256: change.after, change } };
    },
  };
}
