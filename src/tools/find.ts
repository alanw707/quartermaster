import { Type } from "@mariozechner/pi-ai";
import { CappedLines } from "./cap.ts";
import { outputCapOf, searchStart, type ToolContext, type UndescribedTool } from "./context.ts";
import { globMatcher, globStart, walkFolder } from "./walk.ts";

const parameters = Type.Object({
  pattern: Type.String({ description: "Such as *.ts or src/**/*.test.ts." }),
  path: Type.Optional(Type.String({ description: "Default: the session's folder." })),
});

export function findTool(context: ToolContext): UndescribedTool<typeof parameters> {
  return {
    name: "find",
    readOnly: true,
    label: "Find",
    parameters,
    async execute(_id, { pattern, path }, signal) {
      const start = searchStart(context, path);
      if (start.kind !== "folder") throw new Error(`Not a folder: ${path}. The find tool searches a folder; use ls or read for one file.`);
      const matches = globMatcher(pattern);
      const out = new CappedLines(outputCapOf(context));
      const gitignore = context.gitignore !== false;
      // A glob that names its folders (`src/app/**/*.ts`) is walked from there, not from the top.
      const begin = globStart(context.cwd, start.shown, pattern, { gitignore });
      // The folder it begins at is a path the full walk would have met first.
      if (begin !== undefined && begin !== start.shown && matches(begin)) out.add(`${begin}/`);
      if (begin !== undefined && !out.cut) {
        await walkFolder(
          context.cwd,
          begin,
          (entry) => {
            if (!matches(entry.path)) return true;
            return out.add(entry.kind === "file" ? entry.path : `${entry.path}/`);
          },
          { gitignore, excludePath: context.excludePath, ...(signal ? { signal } : {}) },
        );
      }
      if (signal?.aborted) throw new Error("The search was interrupted.");
      if (out.lines.length === 0 && !out.cut) {
        return { content: [{ type: "text", text: `No paths match ${pattern} in ${start.shown}.` }], details: { found: 0 } };
      }
      const text = out.text("paths", "Narrow the search with path or a more exact pattern.");
      return { content: [{ type: "text", text }], details: { found: out.lines.length, ...(out.cut ? { capped: true } : {}) } };
    },
  };
}
