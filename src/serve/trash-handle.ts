import { dlopen, ptr } from "bun:ffi";
import { toNamespacedPath } from "node:path";

// Windows x64. Pin directory components before opening children. Deny write
// and delete sharing while validating; never follow junctions or symlinks.
function kernel() {
  return dlopen("kernel32.dll", {
    CreateFileW: { args: ["ptr", "u32", "u32", "ptr", "u32", "u32", "ptr"], returns: "i64" },
    GetFileInformationByHandle: { args: ["i64", "ptr"], returns: "i32" },
    SetFileInformationByHandle: { args: ["i64", "u32", "ptr", "u32"], returns: "i32" },
    CloseHandle: { args: ["i64"], returns: "i32" },
  });
}
let library: ReturnType<typeof kernel> | undefined;
const BACKUP_SEMANTICS = 0x02000000, OPEN_REPARSE_POINT = 0x00200000;
const REPARSE_POINT = 0x400, DIRECTORY = 0x10, DELETE = 0x10000;

export function pinTrashEntry<T>(path: string, directory: boolean, remove: boolean, work: () => T): T {
  const api = (library ??= kernel()).symbols;
  const name = Buffer.from(toNamespacedPath(path) + "\0", "utf16le");
  // Attribute-only directory handles don't enforce sharing against rename.
  const access = 0x80 | (directory ? 1 : 0) | (remove ? DELETE : 0); // READ_ATTRIBUTES | LIST_DIRECTORY | DELETE
  const handle = api.CreateFileW(ptr(name), access, 1, null, 3,
    BACKUP_SEMANTICS | OPEN_REPARSE_POINT, null);
  if (handle === -1n) throw Error("Cannot lock Trash entry");
  try {
    const info = Buffer.alloc(52); // BY_HANDLE_FILE_INFORMATION
    if (!api.GetFileInformationByHandle(handle, ptr(info))) throw Error("Cannot inspect Trash entry");
    const flags = info.readUInt32LE();
    if (flags & REPARSE_POINT || !!(flags & DIRECTORY) !== directory) throw Error("Unexpected Trash entry");
    const result = work();
    if (remove) {
      // FileDispositionInfo marks this exact opened object, not a later pathname lookup.
      const disposition = Buffer.from([1]);
      if (!api.SetFileInformationByHandle(handle, 4, ptr(disposition), disposition.length)) throw Error("Cannot remove Trash entry");
    }
    return result;
  } finally { api.CloseHandle(handle); }
}
