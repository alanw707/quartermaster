import { realpathSync, statSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import { Gitignore } from "./gitignore.ts";

/**
 * A glob as the search tools take it: one with no `/` matches a name at any
 * depth (`*.ts`), one with a `/` matches the whole path from the session's
 * folder (`src/**\/*.ts`). `**`, `*`, `?`, `[...]` and `{a,b}` work as usual.
 */
export function globMatcher(pattern: string): (path: string) => boolean {
  const cleaned = pattern.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  const glob = new Bun.Glob(cleaned);
  if (!cleaned.includes("/")) return (path) => glob.match(path.slice(path.lastIndexOf("/") + 1));
  return (path) => glob.match(path);
}

/** One entry met by `walkFolder`. */
export type WalkEntry = {
  /** Relative to the walk's root, with `/`. */
  path: string;
  /** The full path on disk. */
  full: string;
  /**
   * `file` or `folder`; `link` for a link (symlink or junction) to a folder,
   * which is listed but never entered, so a walk cannot loop or leave the root.
   * A link to a file inside the root counts as a `file`.
   */
  kind: "file" | "folder" | "link";
};

export type WalkOptions = {
  /** Skip what `.gitignore` files ignore (default true). `.git/` is skipped either way. */
  gitignore?: boolean;
  /** Stops the walk between folders. */
  signal?: AbortSignal;
  /** Go no deeper than the start folder's own entries. */
  shallow?: boolean;
};

/**
 * Walk a folder tree under `root`, starting at `start` (relative to `root`,
 * with `/`; "" or "." for the root itself), calling `visit` for every entry
 * that is not ignored, folders before what is in them. `visit` returns false
 * to stop the walk. Entries come in the order of their sorted paths. Links that lead
 * outside `root` are skipped, and links to folders are never entered.
 *
 * Returns how many entries `.gitignore` rules hid at the start folder's own
 * level, which `ls` reports.
 */
export async function walkFolder(
  root: string,
  start: string,
  visit: (entry: WalkEntry) => boolean | void,
  options: WalkOptions = {},
): Promise<{ hidden: number }> {
  const ignore = options.gitignore === false ? undefined : new Gitignore(root);
  const realRoot = realpathSync.native(root);
  const begin = start === "." ? "" : start.replace(/\/+$/, "");
  let hidden = 0;
  let stopped = false;

  const walk = async (folder: string): Promise<void> => {
    if (stopped || options.signal?.aborted) return;
    let dirents;
    try {
      dirents = await readdir(join(root, folder), { withFileTypes: true });
    } catch {
      // A folder that cannot be read is left out, as one that is not there.
      return;
    }
    // A folder sorts as its name with "/", so the walk meets paths in the order of their sorted full paths.
    const key = (d: (typeof dirents)[number]) => (d.isDirectory() ? d.name + "/" : d.name);
    dirents.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
    for (const dirent of dirents) {
      if (stopped || options.signal?.aborted) return;
      const path = folder === "" ? dirent.name : `${folder}/${dirent.name}`;
      const full = join(root, path);
      let kind: WalkEntry["kind"];
      if (dirent.isSymbolicLink()) {
        let target;
        try {
          target = realpathSync.native(full);
        } catch {
          continue; // A broken link.
        }
        const fromRoot = relative(realRoot, target);
        if (fromRoot.startsWith("..") || isAbsolute(fromRoot)) continue;
        kind = statSync(target).isDirectory() ? "link" : "file";
      } else if (dirent.isDirectory()) {
        kind = "folder";
      } else if (dirent.isFile()) {
        kind = "file";
      } else {
        continue; // Sockets, devices and the like.
      }
      const isDir = kind !== "file";
      if (dirent.name === ".git") {
        if (folder === begin) hidden++;
        continue;
      }
      if (ignore?.ignoresEntry(path, isDir)) {
        if (folder === begin) hidden++;
        continue;
      }
      if (visit({ path, full, kind }) === false) {
        stopped = true;
        return;
      }
      if (kind === "folder" && !options.shallow) await walk(path);
    }
  };

  await walk(begin);
  return { hidden };
}
