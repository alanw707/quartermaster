import { createHash } from "node:crypto";
import { lstatSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { pinTrashEntry } from "./trash-handle.ts";
import { withFileLock } from "../file-update.ts";
import { firstLines } from "../record.ts";
import { journalPending, validRestoreId } from "./restore-trash.ts";

const stat = (path: string) => lstatSync(path, { bigint: true, throwIfNoEntry: false });
const changed = "Trash changed or contains unsafe entries. Review storage before trying again.";
const waiting = "An earlier restore stopped part way. Settle it in Storage before emptying Trash.";
function directory(path: string) {
  const info = stat(path);
  if (!info) return false;
  if (!info.isDirectory() || info.isSymbolicLink()) throw Error(changed);
  return true;
}
function identity(path: string) {
  const info = stat(path);
  if (!info?.isFile() || info.nlink !== 1n) throw Error(changed);
  return { key: [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":"), bytes: Number(info.size) };
}

function folderId(path: string) {
  const info = stat(path);
  if (!info?.isDirectory()) throw Error(changed);
  return [info.dev, info.ino, info.birthtimeNs].join(":");
}

// Only recognized session files, never recursive removal or paths from a record.
function inventory(home: string) {
  const root = join(home, "trash"), trash = join(root, "sessions"), live = join(home, "sessions");
  const names = directory(root) && directory(trash) ? readdirSync(trash).sort() : [];
  const ids = names.filter(name => name.endsWith(".jsonl")).map(name => name.slice(0, -6));
  const remaining = new Set(names);
  const files = new Map<string, string>();
  const folders = new Map<string, string>();
  let bytes = 0, drafts = 0, outputs = 0;
  const liveIds = new Set(directory(live) ? readdirSync(live).map(name => name.split(".")[0]!.toLowerCase()) : []);
  function include(name: string) {
    const path = join(trash, name);
    const file = identity(path);
    files.set(name, file.key);
    bytes += file.bytes;
  }
  for (const id of ids) {
    if (!validRestoreId(id) || liveIds.has(id.toLowerCase())) throw Error(changed);
    const record = id + ".jsonl", draft = id + ".draft.txt", folder = id + ".outputs";
    if (remaining.delete(draft)) { include(draft); drafts++; }
    if (remaining.delete(folder)) {
      folders.set(folder, folderId(join(trash, folder)));
      for (const name of readdirSync(join(trash, folder)).sort()) {
        // Stored outputs, the browser tool's screenshots, a store's interrupted write, and the outputs index.
        if (!/^(?:[a-f0-9]{64}\.(?:txt|png)|[a-f0-9]{64}\.txt\.\d+\.part|index\.db(?:-shm|-wal|-journal)?)$/.test(name)) throw Error(changed);
        include(join(folder, name));
        if (/\.(?:txt|png)$/.test(name)) outputs++;
      }
    }
    remaining.delete(record);
    include(record);
    const start = JSON.parse(firstLines(join(trash, record), 1, 16 * 1024 * 1024)[0]!);
    if (start.type !== "session_start" || start.sessionId !== id) throw Error(changed);
  }
  if (remaining.size) throw Error(changed);
  const revision = createHash("sha256").update(JSON.stringify([[...folders], ...files])).digest("hex");
  return { trash, files, folders, preview: { ids, drafts, outputs, bytes, revision } };
}
export type EmptyPreview = ReturnType<typeof inventory>["preview"];

export function emptyTrash(home: string, revision?: string): { preview?: EmptyPreview; deleted?: number; problem?: string } {
  try {
    if (journalPending(home)) return { problem: waiting };
    if (revision === undefined) return { preview: inventory(home).preview };
    return withFileLock(join(home, "restore-trash"), () =>
      pinTrashEntry(join(home, "trash"), true, false, () =>
        pinTrashEntry(join(home, "trash", "sessions"), true, false, () => commit(home, revision))));
  } catch (error) { return { problem: error instanceof Error && error.message === waiting ? waiting : changed }; }
}

function commit(home: string, revision: string) {
  const { trash, files, folders, preview } = inventory(home);
  if (!preview.ids.length || revision !== preview.revision) throw Error(changed);
  // Under the restore lock: an unsettled restore may need these originals (#104).
  if (journalPending(home)) throw Error(waiting);
  let deleted = 0;
  try {
    for (const [name, expected] of files) {
      const path = join(trash, name);
      const remove = () => pinTrashEntry(path, false, true, () => {
        if (identity(path).key !== expected) throw Error(changed);
      });
      const parent = dirname(name);
      if (parent !== ".") {
        pinTrashEntry(dirname(path), true, false, () => {
          if (folderId(dirname(path)) !== folders.get(parent)) throw Error(changed);
          remove();
        });
      } else {
        if (name.endsWith(".jsonl")) {
          const folder = name.slice(0, -6) + ".outputs";
          const target = join(trash, folder);
          if (folders.has(folder)) pinTrashEntry(target, true, true, () => {
            if (folderId(target) !== folders.get(folder)) throw Error(changed);
          });
        }
        remove();
        if (name.endsWith(".jsonl")) deleted++;
      }
    }
  } catch {
    return { problem: `Stopped after deleting ${deleted} records. Some related files may be gone. Refresh and review Trash.` };
  }
  return { deleted };
}
