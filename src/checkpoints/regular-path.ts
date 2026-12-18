import { lstatSync, type BigIntStats } from "node:fs";
import { isAbsolute, join } from "node:path";

// No untrusted path from an old manifest can lead the scan outside this
// checkout, including through a directory replaced with a junction.
export function regularPath(cwd: string, path: string): boolean {
  return regularStat(cwd, path) !== false;
}

/**
 * `regularPath`, and the file's own lstat (undefined when it is not there) for a
 * caller that would stat it anyway. `folders`: the verdict on each folder already
 * looked at, shared by the paths of one scan, so a folder is checked once per scan
 * rather than once per file in it. Never kept across scans: a folder may be
 * replaced by a junction between them.
 */
export function regularStat(cwd: string, path: string, folders?: Map<string, boolean>): BigIntStats | undefined | false {
  if (typeof path !== "string" || isAbsolute(path) || path.includes("\0")) return false;
  const parts = path.split(/[\\/]/);
  for (const part of parts) {
    if (!part || part === "." || part === ".." || (process.platform === "win32" && part.includes(":"))) return false;
  }
  let full = cwd;
  for (let i = 0; i < parts.length; i++) {
    full = join(full, parts[i]!);
    const last = i === parts.length - 1;
    if (!last && folders) {
      const known = folders.get(full);
      if (known === false) return false;
      if (known) continue;
    }
    try {
      const stat = lstatSync(full, { throwIfNoEntry: false, bigint: true });
      if (stat?.isSymbolicLink()) {
        if (!last) folders?.set(full, false);
        return false;
      }
      if (last) return stat;
      // A folder that is not there yet is no link either; only one that is there is remembered.
      if (stat) folders?.set(full, true);
    } catch {
      return false;
    }
  }
  return undefined;
}
