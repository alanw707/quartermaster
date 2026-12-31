import { realpathSync, statSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { Gitignore, matchRules } from "./gitignore.ts";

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
  excludePath?: ((full: string) => boolean) | undefined;
  /** Skip what `.gitignore` files ignore (default true). `.git/` is skipped either way. */
  gitignore?: boolean;
  /** Stops the walk between folders. */
  signal?: AbortSignal;
  /** Go no deeper than the start folder's own entries. */
  shallow?: boolean;
  /**
   * Whether to go on into a folder below the start, given the names in it (read already, so asking costs nothing):
   * false leaves out everything in it. A folder is still visited before it is asked about.
   */
  enter?: (folder: string, names: readonly string[]) => boolean;
};

/**
 * Walk a folder tree under `root`, starting at `start` (relative to `root`,
 * with `/`; "" or "." for the root itself), calling `visit` for every entry
 * that is not ignored, folders before what is in them. `visit` returns false
 * (or a promise of false, which the walk waits for before going on: a caller
 * can hold the walk while its work catches up)
 * to stop the walk. Entries come in the order of their sorted paths. Links that lead
 * outside `root` are skipped, and links to folders are never entered.
 *
 * Returns how many entries `.gitignore` rules hid at the start folder's own
 * level, which `ls` reports.
 */
export async function walkFolder(
  root: string,
  start: string,
  visit: (entry: WalkEntry) => boolean | void | Promise<boolean | void>,
  options: WalkOptions = {},
): Promise<{ hidden: number }> {
  const ignore = options.gitignore === false ? undefined : new Gitignore(root);
  const realRoot = realpathSync.native(root);
  const begin = start === "." ? "" : start.replace(/\/+$/, "");
  if (options.excludePath?.(join(root, begin))) return { hidden: 0 };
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
    if (folder !== begin && options.enter && !options.enter(folder, dirents.map((d) => d.name))) return;
    // A folder sorts as its name with "/", so the walk meets paths in the order of their sorted full paths.
    const key = (d: (typeof dirents)[number]) => (d.isDirectory() ? d.name + "/" : d.name);
    dirents.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
    // The rules in force here, worked out once for the folder rather than once per entry.
    const rules = ignore?.rulesIn(folder);
    for (const dirent of dirents) {
      if (stopped || options.signal?.aborted) return;
      const path = folder === "" ? dirent.name : `${folder}/${dirent.name}`;
      const full = join(root, path);
      if (options.excludePath?.(full)) continue;
      let kind: WalkEntry["kind"];
      if (dirent.isSymbolicLink()) {
        let target;
        try {
          target = realpathSync.native(full);
        } catch {
          continue; // A broken link.
        }
        if (options.excludePath?.(target)) continue;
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
      if (rules && rules.length > 0 && matchRules(rules, path, isDir) === true) {
        if (folder === begin) hidden++;
        continue;
      }
      let went = visit({ path, full, kind });
      if (went instanceof Promise) went = await went;
      if (went === false) {
        stopped = true;
        return;
      }
      if (kind === "folder" && !options.shallow) await walk(path);
    }
  };

  await walk(begin);
  return { hidden };
}

/** Characters that make a glob segment more than a plain name. */
const GLOB_SPECIAL = /[*?[\]{}!\\]/;

/**
 * Where a walk for the glob `pattern` under `start` (as `walkFolder` takes it) need begin: the folder named by the
 * glob's plain leading segments (`pkg0/mod0` for `pkg0/mod0/**\/*.ts`), when it is inside `start`, so the rest of the
 * tree is never read. `start` itself when the glob has no such segments (or no `/`, so it matches a name at any depth).
 * Undefined when nothing the walk could meet matches: that folder is outside `start`, is not there under that very
 * name (another case, or through a link, which a walk never enters), is `.git`, or is ignored below `start`.
 */
export function globStart(root: string, start: string, pattern: string, options: { gitignore?: boolean } = {}): string | undefined {
  const cleaned = pattern.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (!cleaned.includes("/") || isAbsolute(start)) return start;
  const segments = cleaned.split("/").slice(0, -1);
  const plain: string[] = [];
  for (const segment of segments) {
    if (segment === "" || segment === "." || segment === ".." || GLOB_SPECIAL.test(segment)) break;
    plain.push(segment);
  }
  if (plain.length === 0) return start;
  const begin = start === "." ? "" : start.replace(/\/+$/, "");
  const prefix = plain.join("/");
  if (begin !== "" && (begin === prefix || begin.startsWith(prefix + "/"))) return start;
  if (begin !== "" && !prefix.startsWith(begin + "/")) return undefined;
  try {
    const realRoot = realpathSync.native(root);
    const real = realpathSync.native(join(root, prefix));
    if (relative(realRoot, real).split(sep).join("/") !== prefix || !statSync(real).isDirectory()) return undefined;
  } catch {
    return undefined;
  }
  const ignore = options.gitignore === false ? undefined : new Gitignore(root);
  const below = begin === "" ? plain : plain.slice(begin.split("/").length);
  let at = begin;
  for (const segment of below) {
    at = at === "" ? segment : `${at}/${segment}`;
    if (segment === ".git" || ignore?.ignoresEntry(at, true)) return undefined;
  }
  return prefix;
}
