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
  /** The text after the frontmatter, trimmed. */
  body: string;
};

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
  for (const key of ["created", "expires"] as const) {
    const date = dateOf(f[key]);
    if (date === false) return { problem: `has a "${key}" that is not a date (YYYY-MM-DD)` };
    dates[key] = date;
  }
  for (const key of ["fromSession", "supersededBy"] as const) {
    if (f[key] !== undefined && f[key] !== null && (typeof f[key] !== "string" || f[key] === "")) return { problem: `has a "${key}" that is not text` };
  }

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
      body: clean.slice(match[0].length).replace(/\r\n?/g, "\n").trim(),
    },
  };
}

/** The memory files in `dir` (`*.md`, not in subfolders), with their size and modification time; none when the folder does not exist. */
export function memoryFilesIn(dir: string): { path: string; size: number; mtimeMs: number }[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const files: { path: string; size: number; mtimeMs: number }[] = [];
  for (const name of names.sort()) {
    if (!name.toLowerCase().endsWith(".md")) continue;
    const path = join(dir, name);
    try {
      const stats = statSync(path);
      if (stats.isFile()) files.push({ path, size: stats.size, mtimeMs: stats.mtimeMs });
    } catch {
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
