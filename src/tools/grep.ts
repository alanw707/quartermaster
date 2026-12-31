import { Type } from "@mariozechner/pi-ai";
import { CappedLines } from "./cap.ts";
import { outputCapOf, searchStart, type ToolContext, type UndescribedTool } from "./context.ts";
import { globMatcher, globStart, walkFolder } from "./walk.ts";

const parameters = Type.Object({
  pattern: Type.String(),
  path: Type.Optional(Type.String({ description: "A file or folder. Default: the session's folder." })),
  glob: Type.Optional(Type.String({ description: "Only files matching it, such as *.ts." })),
  ignoreCase: Type.Optional(Type.Boolean()),
  context: Type.Optional(Type.Integer({ minimum: 0, maximum: 20, description: "Lines around each match." })),
});

/** Files larger than this are not searched. */
const MAX_FILE_BYTES = 5 * 1024 * 1024;
/** A line longer than this is shortened in the output, so one minified line cannot fill it. */
const MAX_LINE_CHARS = 400;
/** Files read and searched at once while the walk goes on; their results are still given in path order. */
const CONCURRENT_FILES = 16;

const decoder = new TextDecoder("utf-8");

function shorten(line: string): string {
  return line.length <= MAX_LINE_CHARS ? line : `${line.slice(0, MAX_LINE_CHARS)}... [${line.length - MAX_LINE_CHARS} more characters]`;
}

/** One file's output: its lines in order, each marked when it is a match; empty when nothing matched. */
type FileHits = { lines: string[]; hit: boolean[] };
const NO_HITS: FileHits = { lines: [], hit: [] };

export function grepTool(context: ToolContext): UndescribedTool<typeof parameters> {
  return {
    name: "grep",
    readOnly: true,
    label: "Grep",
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
      const cap = outputCapOf(context);
      const out = new CappedLines(cap);
      let matches = 0;
      let files = 0;

      /** Search one file, on its own: what it would add to the output, at most about the whole cap of it. */
      const searchFile = async (full: string, shown: string): Promise<FileHits> => {
        let bytes: Uint8Array;
        try {
          const file = Bun.file(full);
          if (file.size > MAX_FILE_BYTES) return NO_HITS;
          bytes = await file.bytes();
        } catch {
          return NO_HITS;
        }
        // A NUL byte near the start marks a binary file.
        if (bytes.subarray(0, 8000).includes(0)) return NO_HITS;
        const lines = decoder.decode(bytes).split(/\r?\n/);
        // A file's last line break ends its last line; it does not start another.
        if (lines.length > 1 && lines.at(-1) === "") lines.pop();
        const hits: number[] = [];
        for (let i = 0; i < lines.length; i++) if (regex.test(lines[i]!)) hits.push(i);
        if (hits.length === 0) return NO_HITS;
        const isMatch = new Set(hits);
        const result: FileHits = { lines: [], hit: [] };
        let size = 0;
        const push = (line: string, hit: boolean) => {
          result.lines.push(line);
          result.hit.push(hit);
          size += line.length + 1;
          return size <= cap;
        };
        let shownUpTo = -1;
        for (const hit of hits) {
          const from = Math.max(0, hit - around, shownUpTo + 1);
          if (around > 0 && shownUpTo >= 0 && from > shownUpTo + 1 && !push("--", false)) return result;
          const to = Math.min(lines.length - 1, hit + around);
          for (let i = from; i <= to; i++) {
            if (i <= shownUpTo) continue;
            const isHit = isMatch.has(i);
            if (!push(isHit ? `${shown}:${i + 1}: ${shorten(lines[i]!)}` : `${shown}-${i + 1}- ${shorten(lines[i]!)}`, isHit)) return result;
            shownUpTo = i;
          }
        }
        return result;
      };

      /** Add one file's output, in turn; false once the output is full. */
      const take = (found: FileHits): boolean => {
        if (found.lines.length === 0) return true;
        files++;
        for (let i = 0; i < found.lines.length; i++) {
          if (!out.add(found.lines[i]!)) return false;
          if (found.hit[i]) matches++;
        }
        return true;
      };

      if (start.kind === "file") {
        take(await searchFile(start.full, start.shown));
      } else {
        // The walk lists the files in path order; up to CONCURRENT_FILES are read at once as it goes, and their
        // results are taken in that order, the oldest first. The walk stops as soon as the output is full.
        const window: Promise<FileHits>[] = [];
        let full = false;
        const gitignore = context.gitignore !== false;
        const begin = glob ? globStart(context.cwd, start.shown, glob, { gitignore }) : start.shown;
        if (begin !== undefined) {
          await walkFolder(
            context.cwd,
            begin,
            async (entry) => {
              if (entry.kind !== "file" || !wanted(entry.path)) return true;
              window.push(searchFile(entry.full, entry.path));
              while (window.length >= CONCURRENT_FILES) {
                if (!take(await window.shift()!)) {
                  full = true;
                  return false;
                }
              }
              return true;
            },
            { gitignore, excludePath: context.excludePath, ...(signal ? { signal } : {}) },
          );
        }
        while (!full && window.length > 0) {
          if (signal?.aborted) break;
          if (!take(await window.shift()!)) full = true;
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
