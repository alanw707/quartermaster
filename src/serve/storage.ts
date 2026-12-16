import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";

/** Logical bytes, not disk allocation or bytes safe to reclaim. No link traversal. */
export async function storageInventory(home: string) {
  const totals = { drafts: 0, trashDrafts: 0, records: 0, bytes: 0, outputs: 0, trashRecords: 0, trashBytes: 0, trashOutputs: 0, checkpoints: 0, unknown: 0 };
  type Category = "live" | "trash" | "outputs" | "trashOutputs" | "checkpoints";
  async function scan(path: string, category: Category, optional = false): Promise<void> {
    try {
      const dir = await lstat(path);
      if (!dir.isDirectory() || dir.isSymbolicLink()) { totals.unknown++; return; }
      for (const entry of await readdir(path, { withFileTypes: true })) {
        const file = join(path, entry.name);
        if (entry.isSymbolicLink()) { totals.unknown++; continue; }
        const root = category === "live" || category === "trash";
        if (entry.isDirectory()) {
          if (!root) await scan(file, category);
          else if (entry.name.endsWith(".outputs")) await scan(file, category === "live" ? "outputs" : "trashOutputs");
          continue;
        }
        const draft = root && entry.name.endsWith(".draft.txt");
        if (!entry.isFile() || (root && !draft && !entry.name.endsWith(".jsonl"))) continue;
        try {
          const stat = await lstat(file);
          if (!stat.isFile()) { totals.unknown++; continue; }
          if (draft) totals[category === "live" ? "drafts" : "trashDrafts"] += stat.size;
          else if (category === "live") { totals.records++; totals.bytes += stat.size; }
          else if (category === "trash") { totals.trashRecords++; totals.trashBytes += stat.size; }
          else totals[category] += stat.size;
        } catch { totals.unknown++; }
      }
    } catch (error) {
      if (!optional || (error as NodeJS.ErrnoException).code !== "ENOENT") totals.unknown++;
    }
  }
  try {
    const file = await lstat(join(home, "home-draft.txt"));
    if (file.isFile()) totals.drafts += file.size;
    else totals.unknown++;
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") totals.unknown++; }
  await scan(join(home, "sessions"), "live", true);
  const trash = join(home, "trash");
  try {
    if ((await lstat(trash)).isDirectory()) await scan(join(trash, "sessions"), "trash", true);
    else totals.unknown++;
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") totals.unknown++; }
  await scan(join(home, "checkpoints"), "checkpoints", true);
  return totals;
}
