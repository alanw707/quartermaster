import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { qmHome } from "../paths.ts";
import { sha256 } from "../requests.ts";
import { PROJECT_FOLDER } from "../settings.ts";

/**
 * Memory files (ADR-0015): one markdown file per memory, its frontmatter
 * saying what it is. The files are the truth; the index (index.ts) is
 * derived from them. The user's live in `<home>/memory/`, a project's in
 * `<folder>/.quartermaster/memory/`. A memory's id is its file name without
 * `.md`: a slug of its description and a short hash, when Quartermaster names it.
 */

export const MEMORY_TYPES = ["user", "feedback", "project", "reference", "mistake"] as const;
export type MemoryType = (typeof MEMORY_TYPES)[number];

/** Whose a memory is: the developer's own, or the project's (shared by everyone working in it). */
export type MemoryLayer = "user" | "project";

export type Memory = {
  id: string;
  /** The file's absolute path. */
  path: string;
  layer: MemoryLayer;
  /** The SHA-256 of the file's bytes, as `sha256:<hex>`. */
  hash: string;
  description: string;
  type: MemoryType;
  pinned: boolean;
  tags: string[];
  /** `YYYY-MM-DD`, when given. */
  created?: string;
  fromSession?: string;
  /** `YYYY-MM-DD`: the last day the memory holds. */
  expires?: string;
  /** The id of the memory that replaced this one. */
  supersededBy?: string;
  /**
   * Provenance (milestone thirteen, ticket 01). `source`: the sessions it
   * came from (an older file's `fromSession` is read as one); `approved`: the
   * day the developer approved it; `verified`: the last day a check or the
   * developer confirmed it; `retired`: kept on disk but no longer recalled;
   * `files`: the files it is about, each with its hash when last verified;
   * `conflict`: a disagreement the developer accepted from a retrospective.
   */
  source: string[];
  approved?: string;
  verified?: string;
  retired?: boolean;
  files: MemoryFileRef[];
  conflict?: MemoryConflict;
  /** The text after the frontmatter, trimmed. */
  body: string;
};

/**
 * A file a memory is about, as its frontmatter names it: relative to the
 * project's folder for a project memory, absolute for the user's; `hash` the
 * file's SHA-256 when the memory was last verified (none when not known).
 */
export type MemoryFileRef = { path: string; hash?: string };

/**
 * A disagreement found by a retrospective and accepted by the developer:
 * with another memory (`with`), or with what a session did (`session` alone).
 * `found` is the day it was accepted; it stands until the memory is verified,
 * edited, superseded or retired.
 */
export type MemoryConflict = { with?: string; session?: string; why: string; found?: string };

export function userMemoryDir(home = qmHome()): string {
  return join(home, "memory");
}

export function projectMemoryDir(cwd: string): string {
  return join(cwd, PROJECT_FOLDER, "memory");
}

/** The id Quartermaster gives a new memory: its description as a slug of at most 48 characters, then 6 hex digits of its hash. */
export function memoryId(description: string): string {
  const slug = description
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/, "");
  const hash = sha256(description).slice("sha256:".length, "sha256:".length + 6);
  return slug ? `${slug}-${hash}` : hash;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

/** A date field as `YYYY-MM-DD`: YAML may hand back a string or, for an unquoted date, a Date. */
function dateOf(value: unknown): string | undefined | false {
  if (value === undefined || value === null) return undefined;
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
  if (typeof value === "string" && DATE.test(value.trim())) return value.trim();
  return false;
}

/** `source` as a list of session ids, an older `fromSession` added when not in it; false when not usable. */
function sourceOf(value: unknown, fromSession: unknown): string[] | false {
  let list: string[] = [];
  if (value !== undefined && value !== null) {
    const given = typeof value === "string" ? [value] : value;
    if (!Array.isArray(given) || !given.every((id) => typeof id === "string" || typeof id === "number")) return false;
    list = given.map((id) => String(id).trim()).filter(Boolean);
  }
  if (typeof fromSession === "string" && fromSession && !list.includes(fromSession)) list.unshift(fromSession);
  return list;
}

/** `files` as a list of paths (hashes not known) or a map of paths to hashes; false when neither. */
function filesOf(value: unknown): MemoryFileRef[] | false {
  if (value === undefined || value === null) return [];
  if (Array.isArray(value)) {
    if (!value.every((path) => typeof path === "string" && path.trim())) return false;
    return value.map((path: string) => ({ path: path.trim() }));
  }
  if (typeof value !== "object") return false;
  const files: MemoryFileRef[] = [];
  for (const [path, hash] of Object.entries(value as Record<string, unknown>)) {
    if (!path.trim()) return false;
    if (hash === null || hash === undefined || hash === "") files.push({ path: path.trim() });
    else if (typeof hash === "string") files.push({ path: path.trim(), hash: hash.trim() });
    else return false;
  }
  return files;
}

/** `conflict` as its fields; undefined when absent, false when not usable. */
function conflictOf(value: unknown): MemoryConflict | undefined | false {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) return false;
  const c = value as Record<string, unknown>;
  if (typeof c.why !== "string" || !c.why.trim()) return false;
  const found = dateOf(c.found);
  if (found === false) return false;
  for (const key of ["with", "session"] as const) if (c[key] !== undefined && typeof c[key] !== "string") return false;
  return {
    ...(typeof c.with === "string" && c.with ? { with: c.with } : {}),
    ...(typeof c.session === "string" && c.session ? { session: c.session } : {}),
    why: c.why.trim(),
    ...(found ? { found } : {}),
  };
}

/**
 * A memory file's text with top-level frontmatter fields set (as JSON, which
 * YAML reads the same) or, for an undefined value, removed; everything else
 * as written. A field set anew goes at the end of the frontmatter.
 */
export function withFrontmatter(text: string, fields: Record<string, unknown>): string {
  const match = /^(﻿?---\r?\n)([\s\S]*?)(\r?\n---[ \t]*(?:\r?\n|$))/.exec(text);
  if (!match) throw new Error("the memory file has no frontmatter");
  const eol = match[1]!.endsWith("\r\n") ? "\r\n" : "\n";
  const lines = match[2]!.split(/\r?\n/);
  const kept: string[] = [];
  let skipping = false;
  for (const line of lines) {
    const key = /^([A-Za-z_][A-Za-z0-9_-]*)\s*:/.exec(line)?.[1];
    if (key !== undefined) skipping = key in fields;
    else if (!/^[ \t-]/.test(line) && line.trim() !== "") skipping = false;
    if (!skipping) kept.push(line);
  }
  for (const [key, value] of Object.entries(fields)) if (value !== undefined) kept.push(`${key}: ${JSON.stringify(value)}`);
  return `${match[1]}${kept.join(eol)}${match[3]}${text.slice(match[0].length)}`;
}

/** The `files` field's value: a map of each path to its hash (null when not known). */
export function filesField(files: readonly MemoryFileRef[]): Record<string, string | null> | undefined {
  if (files.length === 0) return undefined;
  return Object.fromEntries(files.map((file) => [file.path, file.hash ?? null]));
}

/**
 * Read one memory file's text. Returns the memory, or what is wrong with its
 * frontmatter, as the end of "the memory file <path> ...".
 */
export function parseMemory(text: string, where: { path: string; layer: MemoryLayer }): { memory: Memory } | { problem: string } {
  const id = basename(where.path).replace(/\.md$/i, "");
  const hash = sha256(text);
  const clean = text.replace(/^﻿/, "");
  const match = FRONTMATTER.exec(clean);
  if (!match) return { problem: "has no frontmatter (a block between --- lines at the top)" };
  let fields: unknown;
  try {
    fields = Bun.YAML.parse(match[1]!);
  } catch (error) {
    return { problem: `has frontmatter that is not YAML: ${(error as Error).message}` };
  }
  if (typeof fields !== "object" || fields === null || Array.isArray(fields)) return { problem: "has frontmatter that is not a set of fields" };
  const f = fields as Record<string, unknown>;

  if (typeof f.description !== "string" || f.description.trim() === "") return { problem: `has no "description"` };
  if (typeof f.type !== "string" || !(MEMORY_TYPES as readonly string[]).includes(f.type)) {
    return { problem: `has a "type" that is not one of ${MEMORY_TYPES.join(", ")}` };
  }
  if (f.pinned !== undefined && typeof f.pinned !== "boolean") return { problem: `has a "pinned" that is not true or false` };
  let tags: string[] = [];
  if (f.tags !== undefined && f.tags !== null) {
    const list = typeof f.tags === "string" ? f.tags.split(",") : f.tags;
    if (!Array.isArray(list) || !list.every((tag) => typeof tag === "string" || typeof tag === "number")) {
      return { problem: `has "tags" that are not a list of words` };
    }
    tags = list.map((tag) => String(tag).trim()).filter(Boolean);
  }
  const dates: Record<string, string | undefined> = {};
  for (const key of ["created", "expires", "approved", "verified"] as const) {
    const date = dateOf(f[key]);
    if (date === false) return { problem: `has a "${key}" that is not a date (YYYY-MM-DD)` };
    dates[key] = date;
  }
  for (const key of ["fromSession", "supersededBy"] as const) {
    if (f[key] !== undefined && f[key] !== null && (typeof f[key] !== "string" || f[key] === "")) return { problem: `has a "${key}" that is not text` };
  }
  if (f.retired !== undefined && f.retired !== null && typeof f.retired !== "boolean") return { problem: `has a "retired" that is not true or false` };
  const source = sourceOf(f.source, f.fromSession);
  if (source === false) return { problem: `has a "source" that is not a list of session ids` };
  const files = filesOf(f.files);
  if (files === false) return { problem: `has "files" that are not a list of paths or a map of paths to hashes` };
  const conflict = conflictOf(f.conflict);
  if (conflict === false) return { problem: `has a "conflict" that is not a set of fields with a "why"` };

  return {
    memory: {
      id,
      path: where.path,
      layer: where.layer,
      hash,
      description: f.description.trim().replace(/\s+/g, " "),
      type: f.type as MemoryType,
      pinned: f.pinned === true,
      tags,
      ...(dates.created ? { created: dates.created } : {}),
      ...(typeof f.fromSession === "string" ? { fromSession: f.fromSession } : {}),
      ...(dates.expires ? { expires: dates.expires } : {}),
      ...(typeof f.supersededBy === "string" ? { supersededBy: f.supersededBy } : {}),
      source,
      ...(dates.approved ? { approved: dates.approved } : {}),
      ...(dates.verified ? { verified: dates.verified } : {}),
      ...(f.retired === true ? { retired: true } : {}),
      files,
      ...(conflict ? { conflict } : {}),
      body: clean.slice(match[0].length).replace(/\r\n?/g, "\n").trim(),
    },
  };
}

/** The memory files in `dir` (`*.md`, not in subfolders), with their size, modification time and change time; none when the folder does not exist. */
export function memoryFilesIn(dir: string, strict = false): { path: string; size: number; mtimeMs: number; ctimeMs: number }[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (error) {
    if (strict && (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return [];
  }
  const files: { path: string; size: number; mtimeMs: number; ctimeMs: number }[] = [];
  for (const name of names.sort()) {
    if (!name.toLowerCase().endsWith(".md")) continue;
    const path = join(dir, name);
    try {
      const stats = statSync(path);
      if (stats.isFile()) files.push({ path, size: stats.size, mtimeMs: stats.mtimeMs, ctimeMs: stats.ctimeMs });
    } catch (error) {
      if (strict) throw error;
      // Gone since the folder was listed.
    }
  }
  return files;
}

/** Read and parse one memory file. */
export function readMemoryFile(path: string, layer: MemoryLayer): { memory: Memory } | { problem: string } {
  return parseMemory(readFileSync(path, "utf8"), { path, layer });
}

/** The local date, `YYYY-MM-DD`, against which `expires` is judged. */
export function localDay(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}
