import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { blobReferences } from "../checkpoints/gc.ts";
import { readContinuationRecord } from "../record.ts";

/** Read-only inventory, on a worker. Never interpret a path from a record.
 * Hash overlap is conservative: two projects may store separate copies. */
export function trashPreview(home: string, ids: string[]) {
  const selected = new Set(ids);
  const inside = new Set<string>(), outside = new Set<string>();
  const totals = { records: 0, drafts: 0, outputs: 0, checks: 0, bytes: 0, unknown: 0 };
  let budget = 256 * 1024 * 1024;
  function directory(path: string) {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) return false;
    if (!stat.isDirectory() || stat.isSymbolicLink()) { totals.unknown++; return false; }
    return true;
  }
  function assets(dir: string, id: string) {
    const draft = lstatSync(join(dir, id + ".draft.txt"), { throwIfNoEntry: false });
    if (draft?.isFile()) { totals.drafts++; totals.bytes += draft.size; }
    else if (draft) totals.unknown++;
    const outputs = join(dir, id + ".outputs");
    if (!directory(outputs)) return;
    for (const file of readdirSync(outputs)) {
      const stat = lstatSync(join(outputs, file));
      if (!stat.isFile()) { totals.unknown++; continue; }
      totals.outputs++;
      totals.bytes += stat.size;
    }
  }
  function scan(dir: string, live: boolean) {
    if (!directory(dir)) return;
    const files = readdirSync(dir).filter(name => name.endsWith(".jsonl"));
    const chosen = (name: string) => live && selected.has(name.slice(0, -6));
    files.sort((a, b) => Number(chosen(b)) - Number(chosen(a)));
    for (const name of files) {
      try {
        const path = join(dir, name);
        const stat = lstatSync(path);
        if (!stat.isFile()) { totals.unknown++; continue; }
        const include = chosen(name);
        if (include) {
          totals.records++;
          totals.bytes += stat.size;
          assets(dir, name.slice(0, -6));
        }
        if (stat.size > budget) { totals.unknown++; continue; }
        budget -= stat.size;
        const events = readContinuationRecord(path, () => totals.unknown++);
        const start = events.find(e => e.type === "session_start");
        if (start?.sessionId !== name.slice(0, -6)) totals.unknown++;
        if (include) totals.checks += events.filter(e => e.type === "check_run").length;
        const refs = include ? inside : outside;
        // Pending manifests may contain further references. Never infer that
        // a blob is unshared when a manifest hasn't been inspected.
        for (const hash of blobReferences(events, () => { totals.unknown++; return undefined; })) refs.add(hash);
      } catch { totals.unknown++; }
    }
  }
  scan(join(home, "sessions"), true);
  const trash = join(home, "trash");
  if (directory(trash)) scan(join(trash, "sessions"), false);
  totals.unknown += selected.size - totals.records;
  return { ...totals, checkpoints: inside.size, shared: [...inside].filter(hash => outside.has(hash)).length };
}
