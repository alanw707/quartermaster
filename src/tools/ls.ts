import { Type } from "@mariozechner/pi-ai";
import { statSync } from "node:fs";
import { CappedLines } from "./cap.ts";
import { outputCapOf, searchStart, type ToolContext, type UndescribedTool } from "./context.ts";
import { walkFolder } from "./walk.ts";

const parameters = Type.Object({
  path: Type.Optional(Type.String({ description: "The folder to list, relative to the session's folder. Defaults to the session's folder itself." })),
});

export function lsTool(context: ToolContext): UndescribedTool<typeof parameters> {
  return {
    name: "ls",
    label: "List",
    parameters,
    async execute(_id, { path }, signal) {
      const start = searchStart(context, path);
      if (start.kind !== "folder") throw new Error(`Not a folder: ${path}. The ls tool lists a folder; use read for a file.`);
      const out = new CappedLines(outputCapOf(context));
      const prefix = start.shown === "." ? "" : `${start.shown}/`;
      let entries = 0;
      const { hidden } = await walkFolder(
        context.cwd,
        start.shown,
        (entry) => {
          entries++;
          const name = entry.path.slice(prefix.length);
          if (entry.kind === "folder") return out.add(`${name}/`);
          if (entry.kind === "link") return out.add(`${name}/ (link)`);
          let size = "";
          try {
            size = `  ${statSync(entry.full).size} bytes`;
          } catch {
            // Gone since it was listed: shown without a size.
          }
          return out.add(`${name}${size}`);
        },
        { gitignore: context.gitignore !== false, shallow: true, ...(signal ? { signal } : {}) },
      );
      if (signal?.aborted) throw new Error("The listing was interrupted.");
      let text = out.lines.length === 0 && !out.cut ? `${start.shown} is empty.` : out.text("entries", "List a folder further down instead.");
      if (hidden > 0 && !out.cut) text += `\n\n(${hidden} ${hidden === 1 ? "entry" : "entries"} not shown: ignored by .gitignore, or .git)`;
      return { content: [{ type: "text", text }], details: { entries, hidden, ...(out.cut ? { capped: true } : {}) } };
    },
  };
}
