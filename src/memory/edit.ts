import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { qmHome } from "../paths.ts";
import { filesField, localDay, memoryFilesIn, memoryId, MEMORY_TYPES, parseMemory, projectMemoryDir, userMemoryDir, type Memory, type MemoryLayer, type MemoryType } from "./files.ts";
import { MemoryIndex, type Match, type MemoryUse } from "./index.ts";
import { recordVerification } from "./integrity.ts";
import { sha256 } from "../requests.ts";
import { rehashed } from "./provenance.ts";

/**
 * Memory as Settings' Memory tab changes it (milestone five, ticket 11). The
 * files are the truth (ADR-0015): every change is a change to a file, and the
 * index (`index.db`) is refreshed from the files afterwards, as ticket 09's
 * sessions do. A deleted memory is moved to the bin folder `memory/.deleted/`,
 * never removed: the folder is not read, as `memoryFilesIn` takes no subfolders.
 *
 * Provenance (milestone thirteen, ticket 01): a change of what a memory says
 * (description, type, tags, text, files) is the developer's, so it is stamped
 * approved (when it was not) and verified today, its files hashed afresh and
 * any conflict cleared. Approve, verify and retire change only those fields.
 */

/** The bin folder of a memory folder. */
export const DELETED_FOLDER = ".deleted";

/** A memory file as the tab lists it: the memory, or why its file cannot be used. */
export type ListedMemory = { memory: Memory; problem?: undefined } | { memory?: undefined; problem: string; path: string; layer: MemoryLayer };

/** The changes an edit may make. A field left out is kept. */
export type MemoryChanges = { description?: string; type?: MemoryType; tags?: string[]; pinned?: boolean; body?: string; expires?: string | null; files?: string[] };

/** Whether changes change what a memory says (not only its pin or expiry). */
const saysOtherwise = (changes: MemoryChanges) => ["description", "type", "tags", "body", "files"].some((key) => changes[key as keyof MemoryChanges] !== undefined);

/** A memory as the developer confirmed it on `day`: approved (kept when it was), verified, its files hashed now, no conflict. */
function confirmed(memory: Memory, day: string): Memory {
  const { conflict: _c, ...rest } = memory;
  return { ...rest, approved: memory.approved ?? day, verified: day, files: rehashed(memory) };
}

/** What a memory problem is: a missing memory, or a value that cannot be written. */
export class MemoryEditError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409,
  ) {
    super(message);
  }
}

/** The memory folder of a layer: the user's, or the project's in `cwd`. */
export function memoryDir(layer: MemoryLayer, cwd: string | undefined): string {
  if (layer === "user") return userMemoryDir();
  if (cwd === undefined) throw new MemoryEditError("a project memory needs cwd, the project's folder", 400);
  return projectMemoryDir(cwd);
}

/** Every memory file of the user's and, with `cwd`, the project's folder: the project's first, each by id. Superseded and expired ones included. */
export function listMemories(cwd: string | undefined): ListedMemory[] {
  const layers: MemoryLayer[] = cwd === undefined ? ["user"] : ["project", "user"];
  const seen = new Set<string>();
  const listed: ListedMemory[] = [];
  for (const layer of layers) {
    const dir = memoryDir(layer, cwd);
    // A folder in the home's own folder would list the user's memories twice.
    if (seen.has(dir.toLowerCase())) continue;
    seen.add(dir.toLowerCase());
    for (const { path } of memoryFilesIn(dir)) {
      const read = parseMemory(readFileSync(path, "utf8"), { path, layer });
      listed.push("memory" in read ? { memory: read.memory } : { problem: read.problem, path, layer });
    }
  }
  return listed;
}

/** The best matches for `text`, as `memory_search` finds them, for a session in `cwd` (or the user's memories alone). */
export function searchMemories(text: string, cwd: string | undefined): Match[] {
  return withIndex((index) => {
    index.refresh(folderFor(cwd));
    return index.search(text, { cwd: folderFor(cwd) });
  });
}

/** One memory by layer and id. Throws a 404 `MemoryEditError` when there is none. */
export function readMemory(layer: MemoryLayer, id: string, cwd: string | undefined): Memory {
  const path = pathOf(layer, id, cwd);
  if (!existsSync(path)) throw new MemoryEditError(`there is no ${layer} memory "${id}"`, 404);
  const read = parseMemory(readFileSync(path, "utf8"), { path, layer });
  if (!("memory" in read)) throw new MemoryEditError(`the memory file ${path} ${read.problem}; fix it by hand`, 409);
  return read.memory;
}

/** Change a memory in place (its description, type, tags, pin, body, expiry), keeping its id and every other field. */
export function editMemory(layer: MemoryLayer, id: string, changes: MemoryChanges, cwd: string | undefined, now = new Date()): Memory {
  const memory = readMemory(layer, id, cwd);
  const changed = applied(memory, changes);
  const next = saysOtherwise(changes) ? confirmed(changed, localDay(now)) : changed;
  writeMemoryFile(memory.path, next, rawFields(memory.path));
  return refreshed(layer, id, cwd);
}

/**
 * Replace a memory with a new one (the glossary: a changed memory is
 * superseded, not deleted). The new memory is written beside the old, named
 * from its description, with `created` today; the old one's `supersededBy`
 * names it, so it leaves the index, recall and search but stays on disk.
 */
export function supersedeMemory(layer: MemoryLayer, id: string, changes: MemoryChanges, cwd: string | undefined, now = new Date()): { old: Memory; memory: Memory } {
  const old = readMemory(layer, id, cwd);
  if (old.supersededBy) throw new MemoryEditError(`the memory "${id}" is already superseded by "${old.supersededBy}"`, 409);
  const next = confirmed(applied(old, changes), localDay(now));
  const newId = memoryId(next.description);
  const path = pathOf(layer, newId, cwd);
  if (existsSync(path)) throw new MemoryEditError(`a memory "${newId}" is already there; change the description`, 409);
  const { supersededBy: _s, created: _c, ...kept } = next;
  writeMemoryFile(path, { ...kept, created: localDay(now) }, {});
  writeMemoryFile(old.path, { ...old, supersededBy: newId }, rawFields(old.path));
  return { old: refreshed(layer, id, cwd), memory: refreshed(layer, newId, cwd) };
}

/** The developer approves a memory as it is: `approved` today (kept when it was already). */
export function approveMemory(layer: MemoryLayer, id: string, cwd: string | undefined, now = new Date()): Memory {
  const memory = readMemory(layer, id, cwd);
  if (!memory.approved) writeMemoryFile(memory.path, { ...memory, approved: localDay(now) }, rawFields(memory.path));
  return refreshed(layer, id, cwd);
}

/** The developer confirms a memory still holds: approved, verified today, its files' hashes as they are now, and any conflict cleared. */
export function verifyMemory(layer: MemoryLayer, id: string, cwd: string | undefined, now = new Date(), expectedHash?: string): Memory {
  const memory = readMemory(layer, id, cwd);
  if (expectedHash !== undefined && expectedHash !== memory.hash) throw new MemoryEditError("Memory changed. Reload and review it before verifying.", 409);
  const hash = writeMemoryFile(memory.path, confirmed(memory, localDay(now)), rawFields(memory.path));
  if (expectedHash !== undefined) recordVerification(memory.path, hash);
  return refreshed(layer, id, cwd);
}

/** Retire a memory, or bring it back: the file stays, with `retired: true`, and leaves the index, recall and search. */
export function retireMemory(layer: MemoryLayer, id: string, cwd: string | undefined, retired = true): Memory {
  const memory = readMemory(layer, id, cwd);
  const { retired: _r, ...rest } = memory;
  writeMemoryFile(memory.path, retired ? { ...rest, retired: true } : rest, rawFields(memory.path));
  return refreshed(layer, id, cwd);
}

/** Move a memory file to its folder's bin, `.deleted/`, under a new name when one of its name is already there. Returns where it went. */
export function deleteMemory(layer: MemoryLayer, id: string, cwd: string | undefined, now = new Date()): string {
  const path = pathOf(layer, id, cwd);
  if (!existsSync(path)) throw new MemoryEditError(`there is no ${layer} memory "${id}"`, 404);
  const bin = join(dirname(path), DELETED_FOLDER);
  mkdirSync(bin, { recursive: true });
  let target = join(bin, basename(path));
  if (existsSync(target)) target = join(bin, `${id}.${now.toISOString().replace(/[:.]/g, "-")}.md`);
  renameSync(path, target);
  withIndex((index) => index.refresh(folderFor(cwd)));
  return target;
}

// ------------------------------------------------------------------ files

/** A memory id is a file name without `.md`: letters, digits, `.`, `_` and `-`. */
function pathOf(layer: MemoryLayer, id: string, cwd: string | undefined): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)) throw new MemoryEditError(`"${id}" is not a memory id`, 400);
  return join(memoryDir(layer, cwd), `${id}.md`);
}

function applied(memory: Memory, changes: MemoryChanges): Memory {
  const next = { ...memory };
  if (changes.description !== undefined) {
    const description = String(changes.description).trim().replace(/\s+/g, " ");
    if (!description) throw new MemoryEditError("a memory needs a description", 400);
    next.description = description;
  }
  if (changes.type !== undefined) {
    if (!(MEMORY_TYPES as readonly string[]).includes(changes.type)) throw new MemoryEditError(`the type must be one of ${MEMORY_TYPES.join(", ")}`, 400);
    next.type = changes.type;
  }
  if (changes.tags !== undefined) {
    if (!Array.isArray(changes.tags) || !changes.tags.every((tag) => typeof tag === "string")) throw new MemoryEditError("tags must be a list of words", 400);
    next.tags = changes.tags.map((tag) => tag.trim()).filter(Boolean);
  }
  if (changes.pinned !== undefined) {
    if (typeof changes.pinned !== "boolean") throw new MemoryEditError("pinned must be true or false", 400);
    next.pinned = changes.pinned;
  }
  if (changes.body !== undefined) next.body = String(changes.body).replace(/\r\n?/g, "\n").trim();
  if (changes.expires !== undefined) {
    if (changes.expires === null || changes.expires === "") delete next.expires;
    else if (/^\d{4}-\d{2}-\d{2}$/.test(changes.expires)) next.expires = changes.expires;
    else throw new MemoryEditError("expires must be a date, YYYY-MM-DD", 400);
  }
  if (changes.files !== undefined) {
    if (!Array.isArray(changes.files) || !changes.files.every((file) => typeof file === "string")) throw new MemoryEditError("files must be a list of paths", 400);
    const paths = [...new Set(changes.files.map((file) => file.trim().replace(/\\/g, "/")).filter(Boolean))];
    next.files = paths.map((path) => memory.files.find((file) => file.path === path) ?? { path });
  }
  return next;
}

/** The frontmatter fields of a file as written, so fields Quartermaster does not know are kept. */
function rawFields(path: string): Record<string, unknown> {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(readFileSync(path, "utf8").replace(/^﻿/, ""));
  try {
    const fields = match ? Bun.YAML.parse(match[1]!) : undefined;
    return typeof fields === "object" && fields !== null && !Array.isArray(fields) ? (fields as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const KNOWN = ["description", "type", "pinned", "tags", "created", "fromSession", "expires", "supersededBy", "source", "approved", "verified", "retired", "files", "conflict"];

/** A YAML scalar: plain when it reads back as the same string, otherwise double-quoted (JSON's quoting is YAML's). */
const scalar = (value: string) => (/^[A-Za-z0-9][A-Za-z0-9 ,.()/'_+-]*$/.test(value) && !/[ ]$/.test(value) && !/^(true|false|null|yes|no|on|off|~)$/i.test(value) && !/^[\d.+-]+$/.test(value) ? value : JSON.stringify(value));

/**
 * Write a memory as a file: its frontmatter in a fixed order (description,
 * type, pinned when true, tags, created, expires, supersededBy, then the
 * provenance: source, approved, verified, files, conflict, retired),
 * then any field the file had that Quartermaster does not know, then the body.
 */
export function memoryFileText(memory: Omit<Memory, "id" | "path" | "layer" | "hash">, extra: Record<string, unknown> = {}): string {
  const lines = [`description: ${scalar(memory.description)}`, `type: ${memory.type}`];
  if (memory.pinned) lines.push("pinned: true");
  if (memory.tags.length > 0) lines.push(`tags: [${memory.tags.map(scalar).join(", ")}]`);
  if (memory.created) lines.push(`created: ${memory.created}`);
  if (memory.expires) lines.push(`expires: ${memory.expires}`);
  if (memory.supersededBy) lines.push(`supersededBy: ${scalar(memory.supersededBy)}`);
  if (memory.source.length > 0) lines.push(`source: [${memory.source.map(scalar).join(", ")}]`);
  if (memory.approved) lines.push(`approved: ${memory.approved}`);
  if (memory.verified) lines.push(`verified: ${memory.verified}`);
  const files = filesField(memory.files);
  if (files) lines.push(`files: ${JSON.stringify(files)}`);
  if (memory.conflict) lines.push(`conflict: ${JSON.stringify(memory.conflict)}`);
  if (memory.retired) lines.push("retired: true");
  for (const [key, value] of Object.entries(extra)) {
    if (!KNOWN.includes(key) && /^[A-Za-z_][A-Za-z0-9_-]*$/.test(key)) lines.push(`${key}: ${JSON.stringify(value instanceof Date ? value.toISOString().slice(0, 10) : value)}`);
  }
  return `---\n${lines.join("\n")}\n---\n${memory.body}\n`;
}

/** Through a temporary file and a rename, so the index never reads half a file. */
function writeMemoryFile(path: string, memory: Omit<Memory, "id" | "path" | "layer" | "hash">, extra: Record<string, unknown>): string {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  const text = memoryFileText(memory, extra);
  writeFileSync(temporary, text);
  renameSync(temporary, path);
  return sha256(text);
}

/** Bring the index up to date with the files, then read the memory back. */
function refreshed(layer: MemoryLayer, id: string, cwd: string | undefined): Memory {
  withIndex((index) => index.refresh(folderFor(cwd)));
  return readMemory(layer, id, cwd);
}

/** The folder the index is asked about: the project's, or, with none, the home (whose project folder holds no memories). */
const folderFor = (cwd: string | undefined) => cwd ?? qmHome();

function withIndex<T>(use: (index: MemoryIndex) => T): T {
  const index = new MemoryIndex();
  try {
    return use(index);
  } finally {
    index.close();
  }
}

/**
 * The sessions each memory reached (recalled, or read with `memory_get`), as
 * the session records hold them, by id. Empty when the index cannot be read:
 * the Memory tab shows the files whatever happens to the index.
 */
export function memoryUses(cwd: string | undefined): Map<string, MemoryUse[]> {
  try {
    return withIndex((index) => {
      index.refresh(folderFor(cwd));
      return index.uses();
    });
  } catch {
    return new Map();
  }
}
