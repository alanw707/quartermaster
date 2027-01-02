import { Type } from "@mariozechner/pi-ai";
import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { closeSync, lstatSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { copilotHome } from "../paths.ts";
import { readSkillName } from "../skills.ts";
import { forSingleRead, resolveForRead, type ToolContext, type UndescribedTool } from "./context.ts";
import { sha256 } from "../checkpoints/store.ts";

const parameters = Type.Object({
  path: Type.String({ description: "Path of the file, relative to the session's folder." }),
  offset: Type.Optional(Type.Integer({ minimum: 1, description: "First line to return, from 1." })),
  limit: Type.Optional(Type.Integer({ minimum: 1, description: "Number of lines to return." })),
});

/** Above this many bytes a file is never held whole: a read streams it, keeping only the lines asked for. */
export const LARGE_FILE_BYTES = 2 * 1024 * 1024;
/** The lines a read of a large file returns when it gives no `limit` (or no range at all). */
export const LARGE_FILE_LINES = 2000;
/** Characters kept of one line of a large file; the rest is said, not kept. */
const MAX_LARGE_LINE_CHARS = 100_000;
/** How much of the start is looked at for a NUL byte, which marks a binary file (as grep and git do). */
const BINARY_SNIFF_BYTES = 8192;

/**
 * The lines of `text` a ranged read asked for, each with its number, and a
 * last line saying which they are of how many (milestone seven, ticket 06).
 */
export function linesOf(text: string, offset: number | undefined, limit: number | undefined): string {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const first = Math.min(offset ?? 1, lines.length + 1);
  const last = limit === undefined ? lines.length : Math.min(lines.length, first + limit - 1);
  return numbered(lines.slice(first - 1, last), first, lines.length);
}

/** Lines starting at `offset` (of a file of `total`), numbered, with the last line saying which they are. */
function numbered(kept: readonly string[], offset: number | undefined, total: number, note = ""): string {
  const first = Math.min(offset ?? 1, total + 1);
  const last = first + kept.length - 1;
  const body = kept.map((line, index) => `${first + index}\t${line}`);
  const which = last < first ? `no lines: the file has ${total}` : `lines ${first}-${last} of ${total}`;
  return [...body, `[${which}${note}]`].join("\n");
}

const megabytes = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

/** Whether the first bytes of the file hold a NUL. */
function looksBinary(full: string): boolean {
  const fd = openSync(full, "r");
  try {
    const head = Buffer.alloc(BINARY_SNIFF_BYTES);
    const got = readSync(fd, head, 0, BINARY_SNIFF_BYTES, 0);
    return head.subarray(0, got).includes(0);
  } finally {
    closeSync(fd);
  }
}

/**
 * A large file read as a stream: the lines from `first` (1-based), at most `count`, each cut to a length that
 * cannot flood the output; the file's line count; and the SHA-256 of the whole file's text, as `sha256(text)` of
 * the file read whole would give it (the stale-file guard's hash). Lines are found in the bytes, and only the
 * lines kept are decoded, so memory stays at what is kept.
 */
async function streamLines(full: string, first: number, count: number): Promise<{ kept: string[]; total: number; fileSha256: string }> {
  // For valid UTF-8 the text's hash is the bytes' hash; a file with bad bytes is hashed again as decoded text.
  const hash = createHash("sha256");
  let valid = true;
  let carry: Uint8Array = new Uint8Array(0);
  const kept: string[] = [];
  // The line being met (1-based), the file's last byte, and when the line is wanted what is kept of it.
  let line = 1;
  let lastByte = -1;
  let decoder: TextDecoder | undefined;
  let current = "";
  let length = 0;
  const wanted = () => line >= first && line < first + count;
  const addPiece = (bytes: Uint8Array, last = false) => {
    // As `readFileSync(full, "utf8")`: a byte order mark is kept, bad bytes become U+FFFD.
    decoder ??= new TextDecoder("utf-8", { ignoreBOM: true });
    const piece = decoder.decode(bytes, { stream: !last });
    length += piece.length;
    if (current.length < MAX_LARGE_LINE_CHARS) current += piece.slice(0, MAX_LARGE_LINE_CHARS - current.length);
  };
  const endLine = () => {
    if (wanted()) {
      addPiece(new Uint8Array(0), true);
      kept.push(length > current.length ? `${current}... [${length - current.length} more characters]` : current);
    }
    decoder = undefined;
    current = "";
    length = 0;
    line++;
  };
  for await (const chunk of Bun.file(full).stream()) {
    hash.update(chunk);
    if (valid) {
      const bytes = carry.length > 0 ? Buffer.concat([carry, chunk]) : chunk;
      const cut = completeUpTo(bytes);
      valid = isUtf8(bytes.subarray(0, cut));
      carry = bytes.subarray(cut);
    }
    if (chunk.length > 0) lastByte = chunk[chunk.length - 1]!;
    // Lines not wanted are only counted.
    let from = 0;
    for (let at = chunk.indexOf(10); at >= 0; at = chunk.indexOf(10, from)) {
      if (wanted()) {
        addPiece(chunk.subarray(from, at));
        endLine();
      } else line++;
      from = at + 1;
    }
    if (from < chunk.length && wanted()) addPiece(chunk.subarray(from));
  }
  if (carry.length > 0) valid = false;
  // As `linesOf`: a last line without a line break is a line; a last line break starts none.
  const partial = lastByte !== -1 && lastByte !== 10;
  const total = partial ? line : line - 1;
  if (partial && wanted()) endLine();
  return { kept, total, fileSha256: valid ? hash.digest("hex") : await decodedSha256(full) };
}

/** How many of `bytes` end on a whole UTF-8 sequence: a sequence cut off at the end is left for the next chunk. */
function completeUpTo(bytes: Uint8Array): number {
  for (let i = bytes.length - 1; i >= Math.max(0, bytes.length - 4); i--) {
    const byte = bytes[i]!;
    if (byte < 0x80) return bytes.length;
    if (byte >= 0xc0) return bytes.length - i < (byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : 2) ? i : bytes.length;
  }
  return bytes.length;
}

/** The hash of a file's text decoded as `readFileSync(full, "utf8")` decodes it, a stream at a time. */
async function decodedSha256(full: string): Promise<string> {
  const hash = createHash("sha256");
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  for await (const chunk of Bun.file(full).stream()) hash.update(decoder.decode(chunk, { stream: true }));
  hash.update(decoder.decode());
  return hash.digest("hex");
}

/**
 * The file a `skill:<name>[/<file>]` path stands for, in the folder of the session's skill of that name; any other
 * path as given. A command-only skill is not the model's to read, so it is not found.
 */
function skillTarget(context: ToolContext, path: string): string {
  const named = readSkillName(path);
  if (!named) return path;
  const skill = context.skills?.().find((s) => s.name === named.name && !s.commandOnly);
  if (!skill) throw new Error(`No skill named ${named.name} in this session: use a name the skills list gives`);
  return join(skill.folder, named.file);
}

/** User instruction files are readable, not a search root. Reject links and NTFS streams. */
function readPath(context: ToolContext, path: string): string {
  const full = resolve(context.cwd, path);
  const folder = join(dirname(copilotHome()), ".github");
  if (/^[^:]+\.md$/i.test(basename(full)) && relative(folder, dirname(full)) === "" &&
      lstatSync(folder, { throwIfNoEntry: false })?.isDirectory() && lstatSync(full, { throwIfNoEntry: false })?.isFile()) return full;
  return resolveForRead(context, path);
}

export function readTool(context: ToolContext): UndescribedTool<typeof parameters> {
  return {
    name: "read",
    readOnly: true,
    label: "Read",
    parameters,
    async execute(_id, { path, offset, limit }) {
      // Inside the session's folder, or inside a skill's folder (ticket 06), which `skill:<name>` names (issue #101).
      const full = readPath(forSingleRead(context, _id, "read", path), skillTarget(context, path));
      let size: number;
      try {
        const stats = statSync(full);
        if (stats.isDirectory()) throw Object.assign(new Error("a folder"), { code: "EISDIR" });
        size = stats.size;
        if (looksBinary(full)) throw new Error(`${path} is a binary file (${size} bytes, a NUL byte near its start); read shows text only.`);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT") throw new Error(`File not found: ${path}`);
        if (code === "EISDIR") throw new Error(`Not a file but a folder: ${path}`);
        if (code === undefined && error instanceof Error) throw error;
        throw new Error(`Could not read ${path}: ${error instanceof Error ? error.message : String(error)}`);
      }
      const ranged = offset !== undefined || limit !== undefined;
      if (size > LARGE_FILE_BYTES) {
        // A large file is streamed, never held whole. A read without a limit gets the first lines of its range.
        const count = limit ?? LARGE_FILE_LINES;
        const read = await streamLines(full, offset ?? 1, count);
        const note =
          limit === undefined && read.total - (offset ?? 1) + 1 > LARGE_FILE_LINES
            ? `; the file is ${megabytes(size)}, so a read without a limit returns ${LARGE_FILE_LINES} lines: give offset and limit for others`
            : "";
        return { content: [{ type: "text", text: numbered(read.kept, offset, read.total, note) }], details: { fileSha256: read.fileSha256 } };
      }
      let text: string;
      try {
        text = readFileSync(full, "utf8");
      } catch (error) {
        throw new Error(`Could not read ${path}: ${error instanceof Error ? error.message : String(error)}`);
      }
      // A read with no range returns the file as it is; what the model sees of a large one is the preview rules' choice.
      // `fileSha256`: the whole file as the session saw it, ranged read or not, for the stale-file guard (milestone eight).
      const details = { fileSha256: sha256(text) };
      if (!ranged) return { content: [{ type: "text", text }], details };
      return { content: [{ type: "text", text: linesOf(text, offset, limit) }], details };
    },
  };
}
