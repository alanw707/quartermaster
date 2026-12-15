import { Type } from "@mariozechner/pi-ai";
import { readFileSync } from "node:fs";
import { changeFile } from "../checkpoints/change.ts";
import { resolveInFolder, shownPath, type ToolContext, type UndescribedTool } from "./context.ts";

const parameters = Type.Object({
  path: Type.String({ description: "Path of the file, relative to the session's folder." }),
  oldText: Type.String({ description: "The exact text to replace. It must occur once in the file." }),
  newText: Type.String({ description: "The text to put in its place." }),
});

export function editTool(context: ToolContext): UndescribedTool<typeof parameters> {
  return {
    name: "edit",
    label: "Edit",
    parameters,
    async execute(_id, { path, oldText, newText }) {
      const full = resolveInFolder(context, path);
      let bytes: Buffer;
      try {
        bytes = readFileSync(full);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT") throw new Error(`File not found: ${path}. The edit tool changes existing files; use write to create one.`);
        if (code === "EISDIR") throw new Error(`Not a file but a folder: ${path}`);
        throw new Error(`Could not read ${path}: ${error instanceof Error ? error.message : String(error)}`);
      }
      // The stale-file guard (milestone eight): the file must be as this session last saw it.
      context.checkpoints?.seen?.check(full, path, bytes);
      const before = bytes.toString("utf8");
      if (oldText.length === 0) throw new Error("oldText is empty. Give the exact text to replace.");
      const at = before.indexOf(oldText);
      if (at < 0) {
        throw new Error(`The text to replace was not found in ${path}. The file was not changed. The text must match exactly, including whitespace and line endings.`);
      }
      // split misses overlapping occurrences (e.g. lines 1–2 and 2–3 in a/a/a).
      let count = 1;
      for (let next = before.indexOf(oldText, at + 1); next !== -1; next = before.indexOf(oldText, next + 1)) count++;
      if (count > 1) {
        throw new Error(`The text to replace occurs ${count} times in ${path}. The file was not changed. Give more of the surrounding text so that it occurs once.`);
      }
      // Sliced, not String.replace, so "$&" and the like in newText stay literal.
      const after = before.slice(0, at) + newText + before.slice(at + oldText.length);
      let change;
      try {
        // Checkpointed (milestone eight): both contents stored, then the file replaced atomically.
        change = changeFile(context.checkpoints, full, shownPath(context, full), bytes, after, "edit");
      } catch (error) {
        throw new Error(`Could not write ${path}: ${error instanceof Error ? error.message : String(error)}`);
      }
      return {
        content: [{ type: "text", text: `Edited ${path}: replaced ${oldText.length} characters with ${newText.length}.` }],
        // `fileSha256`: the file as this session last saw it, for the stale-file guard; `change`: recorded as `file_changed`.
        details: { fileSha256: change.after, change },
      };
    },
  };
}
