import { createHash } from "node:crypto";
import { lstatSync, readdirSync, rmdirSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { withFileLock } from "../file-update.ts";
import { firstLines } from "../record.ts";
import { validRestoreId } from "./restore-trash.ts";

const stat = (path: string) => lstatSync(path, { bigint: true, throwIfNoEntry: false });
const changed = "Trash changed or contains unsafe entries. Review storage before trying again.";
function directory(path: string) {
  const info = stat(path);
  if (!info) return false;
  if (!info.isDirectory() || info.isSymbolicLink()) throw Error(changed);
  return true;
}
function identity(path: string) {
  const info = stat(path);
  if (!info?.isFile() || info.nlink !== 1n) throw Error(changed);
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":");
}

// Only recognized session files, never recursive removal or paths from a record.
function inventory(home: string) {
  const root = join(home, "trash"), trash = join(root, "sessions"), live = join(home, "sessions");
  const names = directory(root) && directory(trash) ? readdirSync(trash).sort() : [];
  const ids = names.filter(name => name.endsWith(".jsonl")).map(name => name.slice(0, -6));
  const remaining = new Set(names);
  const files = new Map<string, string>();
  const folders: string[] = [];
  let bytes = 0, drafts = 0, outputs = 0;
  const liveIds = new Set(directory(live) ? readdirSync(live).map(name => name.split(".")[0]!.toLowerCase()) : []);
  function include(name: string) {
    const path = join(trash, name);
    files.set(name, identity(path));
    bytes += Number(stat(path)!.size);
  }
  for (const id of ids) {
    if (!validRestoreId(id) || liveIds.has(id.toLowerCase())) throw Error(changed);
    const record = id + ".jsonl", draft = id + ".draft.txt", folder = id + ".outputs";
    if (remaining.delete(draft)) { include(draft); drafts++; }
    if (remaining.delete(folder)) {
      if (!directory(join(trash, folder))) throw Error(changed);
      folders.push(folder);
      for (const name of readdirSync(join(trash, folder)).sort()) {
        if (!/^(?:[a-f0-9]{64}\.txt|index\.db(?:-shm|-wal|-journal)?)$/.test(name)) throw Error(changed);
        include(join(folder, name));
        if (name.endsWith(".txt")) outputs++;
      }
    }
    remaining.delete(record);
    include(record);
    const start = JSON.parse(firstLines(join(trash, record), 1, 16 * 1024 * 1024)[0]!);
    if (start.type !== "session_start" || start.sessionId !== id) throw Error(changed);
  }
  if (remaining.size) throw Error(changed);
  const revision = createHash("sha256").update(JSON.stringify([folders, ...files])).digest("hex");
  return { trash, files, folders, preview: { ids, drafts, outputs, bytes, revision } };
}
export type EmptyPreview = ReturnType<typeof inventory>["preview"];

export function emptyTrash(home: string, revision?: string): { preview?: EmptyPreview; deleted?: number; problem?: string } {
  try {
    if (revision === undefined) return { preview: inventory(home).preview };
    return withFileLock(join(home, "restore-trash"), () => {
      const { trash, files, folders, preview } = inventory(home);
      if (!preview.ids.length || revision !== preview.revision) throw Error(changed);
      let deleted = 0;
      try {
        const pending = new Set(folders);
        for (const [name, expected] of files) {
          const path = join(trash, name);
          if (!directory(join(home, "trash")) || !directory(trash) || !directory(dirname(path)) || identity(path) !== expected) throw Error(changed);
          // Remove the empty output directory before its record so an interruption
          // does not leave a directory that cannot be associated with a session.
          if (name.endsWith(".jsonl")) {
            const folder = name.slice(0, -6) + ".outputs";
            if (pending.has(folder)) rmdirSync(join(trash, folder));
          }
          unlinkSync(path);
          if (name.endsWith(".jsonl")) deleted++;
        }
      } catch {
        return { problem: `Stopped after deleting ${deleted} records. Some related files may be gone. Refresh and review Trash.` };
      }
      return { deleted };
    });
  } catch { return { problem: changed }; }
}
