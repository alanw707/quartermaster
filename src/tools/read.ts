import { Type } from "@mariozechner/pi-ai";
import { readFileSync } from "node:fs";
import { resolveForRead, type ToolContext, type UndescribedTool } from "./context.ts";
import { sha256 } from "../checkpoints/store.ts";

const parameters = Type.Object({
  path: Type.String({ description: "Path of the file, relative to the session's folder." }),
  offset: Type.Optional(Type.Integer({ minimum: 1, description: "First line to return, from 1." })),
  limit: Type.Optional(Type.Integer({ minimum: 1, description: "Number of lines to return." })),
});

/**
 * The lines of `text` a ranged read asked for, each with its number, and a
 * last line saying which they are of how many (milestone seven, ticket 06).
 */
export function linesOf(text: string, offset: number | undefined, limit: number | undefined): string {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const first = Math.min(offset ?? 1, lines.length + 1);
  const last = limit === undefined ? lines.length : Math.min(lines.length, first + limit - 1);
  const body = lines.slice(first - 1, last).map((line, index) => `${first + index}\t${line}`);
  const which = last < first ? `no lines: the file has ${lines.length}` : `lines ${first}-${last} of ${lines.length}`;
  return [...body, `[${which}]`].join("\n");
}

export function readTool(context: ToolContext): UndescribedTool<typeof parameters> {
  return {
    name: "read",
    readOnly: true,
    label: "Read",
    parameters,
    async execute(_id, { path, offset, limit }) {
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
      // A read with no range returns the file as it is; what the model sees of a large one is the preview rules' choice.
      // `fileSha256`: the whole file as the session saw it, ranged read or not, for the stale-file guard (milestone eight).
      const details = { fileSha256: sha256(text) };
      if (offset === undefined && limit === undefined) return { content: [{ type: "text", text }], details };
      return { content: [{ type: "text", text: linesOf(text, offset, limit) }], details };
    },
  };
}
