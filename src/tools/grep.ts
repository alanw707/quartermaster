import type { AgentTool } from "@mariozechner/pi-agent-core";
import { Type } from "@mariozechner/pi-ai";
import { CappedLines } from "./cap.ts";
import { outputCapOf, searchStart, type ToolContext } from "./context.ts";
import { globMatcher, walkFolder } from "./walk.ts";

const parameters = Type.Object({
  pattern: Type.String({ description: "The regular expression to search for, in JavaScript syntax. Matched against each line." }),
  path: Type.Optional(Type.String({ description: "A file or folder to search, relative to the session's folder. Defaults to the whole folder." })),
  glob: Type.Optional(Type.String({ description: "Only search files whose path matches this glob, such as *.ts or src/**/*.md. A glob without / matches file names at any depth." })),
  ignoreCase: Type.Optional(Type.Boolean({ description: "Match without regard to case. Defaults to false." })),
  context: Type.Optional(Type.Integer({ minimum: 0, maximum: 20, description: "Lines to show before and after each match. Defaults to 0." })),
});

/** Files larger than this are not searched. */
const MAX_FILE_BYTES = 5 * 1024 * 1024;
/** A line longer than this is shortened in the output, so one minified line cannot fill it. */
const MAX_LINE_CHARS = 400;

const decoder = new TextDecoder("utf-8");

function shorten(line: string): string {
  return line.length <= MAX_LINE_CHARS ? line : `${line.slice(0, MAX_LINE_CHARS)}... [${line.length - MAX_LINE_CHARS} more characters]`;
}

export function grepTool(context: ToolContext): AgentTool<typeof parameters> {
  return {
    name: "grep",
    label: "Grep",
    description:
      "Search the contents of files in the session's folder for a regular expression. Returns matching lines as `path:line: text`, sorted by path; " +
      "context lines, when asked for, as `path-line- text`. Skips files ignored by .gitignore, the .git folder and binary files.",
    parameters,
    async execute(_id, { pattern, path, glob, ignoreCase, context: around = 0 }, signal) {
      let regex: RegExp;
      try {
        regex = new RegExp(pattern, ignoreCase ? "i" : "");
      } catch (error) {
        throw new Error(`The pattern is not a valid regular expression: ${error instanceof Error ? error.message : String(error)}`);
      }
      const start = searchStart(context, path);
      const wanted = glob ? globMatcher(glob) : () => true;
      const out = new CappedLines(outputCapOf(context));
      let matches = 0;
      let files = 0;

      /** Search one file; false once the output is full. */
      const searchFile = async (full: string, shown: string): Promise<boolean> => {
        let bytes: Uint8Array;
        try {
          const file = Bun.file(full);
          if (file.size > MAX_FILE_BYTES) return true;
          bytes = await file.bytes();
        } catch {
          return true;
        }
        // A NUL byte near the start marks a binary file.
        if (bytes.subarray(0, 8000).includes(0)) return true;
        const lines = decoder.decode(bytes).split(/\r?\n/);
        // A file's last line break ends its last line; it does not start another.
        if (lines.length > 1 && lines.at(-1) === "") lines.pop();
        const hits: number[] = [];
        for (let i = 0; i < lines.length; i++) if (regex.test(lines[i]!)) hits.push(i);
        if (hits.length === 0) return true;
        const isMatch = new Set(hits);
        files++;
        let shownUpTo = -1;
        for (const hit of hits) {
          const from = Math.max(0, hit - around, shownUpTo + 1);
          if (around > 0 && shownUpTo >= 0 && from > shownUpTo + 1 && !out.add("--")) return false;
          const to = Math.min(lines.length - 1, hit + around);
          for (let i = from; i <= to; i++) {
            if (i <= shownUpTo) continue;
            const isHit = isMatch.has(i);
            const line = isHit ? `${shown}:${i + 1}: ${shorten(lines[i]!)}` : `${shown}-${i + 1}- ${shorten(lines[i]!)}`;
            if (!out.add(line)) return false;
            if (isHit) matches++;
            shownUpTo = i;
          }
        }
        return true;
      };

      if (start.kind === "file") {
        await searchFile(start.full, start.shown);
      } else {
        // The walk lists the files in path order; they are then read one at a time, until the output is full.
        const queue: { full: string; path: string }[] = [];
        await walkFolder(
          context.cwd,
          start.shown,
          (entry) => {
            if (entry.kind === "file" && wanted(entry.path)) queue.push({ full: entry.full, path: entry.path });
          },
          { gitignore: context.gitignore !== false, ...(signal ? { signal } : {}) },
        );
        for (const file of queue) {
          if (signal?.aborted) throw new Error("The search was interrupted.");
          if (!(await searchFile(file.full, file.path))) break;
        }
      }
      if (signal?.aborted) throw new Error("The search was interrupted.");
      if (out.lines.length === 0 && !out.cut) {
        return { content: [{ type: "text", text: `No matches for ${pattern} in ${start.shown}.` }], details: { matches: 0, files: 0 } };
      }
      const text = out.text("lines", "Narrow the search with path or glob, or a more exact pattern.");
      return { content: [{ type: "text", text }], details: { matches, files, ...(out.cut ? { capped: true } : {}) } };
    },
  };
}
