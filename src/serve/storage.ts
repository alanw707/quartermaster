import { createReadStream } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { briefTitle, titleOf } from "../sessions.ts";
import type { SessionEvent } from "../session-types.ts";

/** What one record line calls its session: a worker's job, else the developer's message. */
function nameIn(line: string) {
  // Most lines are large and name nothing: not worth parsing.
  if (!line.includes('"user_message"') && !line.includes('"started_from"')) return undefined;
  try {
    const event = JSON.parse(line) as SessionEvent;
    if (event.type === "started_from") return event.kind === "brief" ? briefTitle(event.text) : undefined;
    return titleOf([event]);
  } catch { return undefined; }
}

/** How far into a record a name is looked for. */
const NAME_BYTES = 4 * 1024 * 1024;

/**
 * A trashed session's name is no longer in the session list: read its record up to the line that
 * names it. Read a piece at a time and without blocking, since a Trash can hold many large records.
 */
async function trashTitle(path: string) {
  const parts: Buffer[] = [];
  try {
    for await (const chunk of createReadStream(path, { end: NAME_BYTES - 1 })) {
      let start = 0;
      for (let end = chunk.indexOf(10); end >= 0; end = chunk.indexOf(10, start)) {
        const name = nameIn(Buffer.concat([...parts, chunk.subarray(start, end)]).toString("utf8"));
        if (name) return name;
        parts.length = 0;
        start = end + 1;
      }
      parts.push(chunk.subarray(start));
    }
    // A record cut off by a crash ends without a newline.
    return nameIn(Buffer.concat(parts).toString("utf8"));
  } catch { /* unreadable: listed by its ID */ }
  return undefined;
}

/** Logical bytes, not disk allocation or bytes safe to reclaim. No link traversal. */
export async function storageInventory(home: string) {
  const totals = { drafts: 0, trashDrafts: 0, records: 0, bytes: 0, outputs: 0, trashRecords: 0, trashBytes: 0, trashOutputs: 0, checkpoints: 0, unknown: 0 };
  const sizes = new Map<string, { id: string; trash: boolean; bytes: number; draft: number; outputs: number; record: boolean; title?: string }>();
  type Category = "live" | "trash" | "outputs" | "trashOutputs" | "checkpoints";
  async function scan(path: string, category: Category, optional = false, owner?: string): Promise<void> {
    try {
      const dir = await lstat(path);
      if (!dir.isDirectory() || dir.isSymbolicLink()) { totals.unknown++; return; }
      for (const entry of await readdir(path, { withFileTypes: true })) {
        const file = join(path, entry.name);
        if (entry.isSymbolicLink()) { totals.unknown++; continue; }
        const root = category === "live" || category === "trash";
        if (entry.isDirectory()) {
          if (!root) await scan(file, category, false, owner);
          else if (entry.name.endsWith(".outputs")) await scan(file, category === "live" ? "outputs" : "trashOutputs", false, entry.name.slice(0, -8));
          continue;
        }
        const draft = root && entry.name.endsWith(".draft.txt");
        if (!entry.isFile() || (root && !draft && !entry.name.endsWith(".jsonl"))) continue;
        try {
          const stat = await lstat(file);
          if (!stat.isFile()) { totals.unknown++; continue; }
          if (category !== "checkpoints") {
            const id = owner ?? entry.name.slice(0, draft ? -10 : -6);
            const trash = category === "trash" || category === "trashOutputs";
            const key = `${trash}:${id}`;
            const row = sizes.get(key) ?? { id, trash, bytes: 0, draft: 0, outputs: 0, record: false };
            row.bytes += stat.size;
            if (draft) row.draft += stat.size;
            else if (root) { row.record = true; if (trash) row.title = await trashTitle(file); }
            else row.outputs += stat.size;
            sizes.set(key, row);
          }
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
  return { ...totals, sessions: [...sizes.values()].sort((a, b) => b.bytes - a.bytes) };
}
