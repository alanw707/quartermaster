import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { qmHome } from "./paths.ts";

/**
 * The folders sessions were last started in, for the app's new-session form
 * (milestone four, ticket 08): the last `RECENT_FOLDERS_LIMIT`, most recently
 * used first, kept in `~/.quartermaster/recent-folders.json` as
 * `{ "folders": [...] }`. A session started, continued or started from a
 * Handoff in `qm serve` counts as a use of its folder.
 */

export const RECENT_FOLDERS_LIMIT = 10;

export function recentFoldersPath(): string {
  return join(qmHome(), "recent-folders.json");
}

/** Windows paths name the same folder whatever their case. */
const sameFolder = (a: string, b: string) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);

/** The folders as the file lists them, most recent first. A missing or unreadable file is no folders. */
export function readRecentFolders(): string[] {
  try {
    const parsed = JSON.parse(readFileSync(recentFoldersPath(), "utf8"));
    const folders: unknown = parsed?.folders;
    return Array.isArray(folders) ? folders.filter((f): f is string => typeof f === "string").slice(0, RECENT_FOLDERS_LIMIT) : [];
  } catch {
    return [];
  }
}

/** The recent folders that still exist, most recent first. */
export function recentFolders(): string[] {
  return readRecentFolders().filter((folder) => {
    try {
      return existsSync(folder) && statSync(folder).isDirectory();
    } catch {
      return false;
    }
  });
}

/**
 * Put `folder` first, dropping an earlier mention of it and anything past the
 * limit. Written to a temporary file and renamed over the list, so a reader
 * never sees half a file. A failure to write is reported, never thrown: a
 * session must not fail for its folder's sake.
 */
export function useFolder(folder: string): void {
  const folders = [folder, ...readRecentFolders().filter((f) => !sameFolder(f, folder))].slice(0, RECENT_FOLDERS_LIMIT);
  const path = recentFoldersPath();
  try {
    mkdirSync(dirname(path), { recursive: true });
    const temporary = `${path}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify({ folders }, null, 2) + "\n");
    renameSync(temporary, path);
  } catch (error) {
    console.error(`qm: could not update ${path}: ${(error as Error).message}`);
  }
}
