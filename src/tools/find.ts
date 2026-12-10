import type { AgentTool } from "@mariozechner/pi-agent-core";
import { Type } from "@mariozechner/pi-ai";
import { CappedLines } from "./cap.ts";
import { outputCapOf, searchStart, type ToolContext } from "./context.ts";
import { globMatcher, walkFolder } from "./walk.ts";

const parameters = Type.Object({
  pattern: Type.String({ description: "The glob to match, such as *.ts, src/**/*.test.ts or {README,LICENSE}*. A glob without / matches names at any depth; one with / matches the path from the session's folder." }),
  path: Type.Optional(Type.String({ description: "The folder to search in, relative to the session's folder. Defaults to the whole folder." })),
});

export function findTool(context: ToolContext): AgentTool<typeof parameters> {
  return {
    name: "find",
    label: "Find",
    description:
      "Find files and folders in the session's folder whose path matches a glob. Returns paths relative to the session's folder, sorted, " +
      "folders ending in /. Skips what .gitignore ignores and the .git folder.",
    parameters,
    async execute(_id, { pattern, path }, signal) {
      const start = searchStart(context, path);
      if (start.kind !== "folder") throw new Error(`Not a folder: ${path}. The find tool searches a folder; use ls or read for one file.`);
      const matches = globMatcher(pattern);
      const out = new CappedLines(outputCapOf(context));
      let found = 0;
      await walkFolder(
        context.cwd,
        start.shown,
        (entry) => {
          if (!matches(entry.path)) return true;
          found++;
          return out.add(entry.kind === "file" ? entry.path : `${entry.path}/`);
        },
        { gitignore: context.gitignore !== false, ...(signal ? { signal } : {}) },
      );
      if (signal?.aborted) throw new Error("The search was interrupted.");
      if (out.lines.length === 0 && !out.cut) {
        return { content: [{ type: "text", text: `No paths match ${pattern} in ${start.shown}.` }], details: { found: 0 } };
      }
      const text = out.text("paths", "Narrow the search with path or a more exact pattern.");
      return { content: [{ type: "text", text }], details: { found: out.lines.length, ...(out.cut ? { capped: true } : {}) } };
    },
  };
}
