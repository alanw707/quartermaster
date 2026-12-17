import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";

/** On demand, on the history worker. A directory name is not proof of ownership. */
export function worktreeUsage(home: string) {
  const rows: { name: string; bytes: number; generated: number; unknown: number }[] = [];
  const report = { rows, bytes: 0, generated: 0, unknown: 0 };
  const root = join(home, "worktrees");
  let remaining = 500_000;
  try {
    const base = lstatSync(root, { throwIfNoEntry: false });
    if (!base) return report;
    if (!base.isDirectory() || base.isSymbolicLink()) throw Error("not a local directory");
    for (const name of readdirSync(root)) {
      const row = { name, bytes: 0, generated: 0, unknown: 0 };
      const stack = [{ path: join(root, name), generated: false }];
      while (stack.length) {
        if (--remaining < 0) { row.unknown++; break; }
        const { path, generated } = stack.pop()!;
        try {
          const stat = lstatSync(path);
          if (stat.isSymbolicLink()) row.unknown++;
          else if (stat.isDirectory()) {
            for (const child of readdirSync(path)) {
              stack.push({ path: join(path, child), generated: generated || ["target", "node_modules", "dist"].includes(child) });
            }
          } else if (stat.isFile()) {
            row.bytes += stat.size;
            if (generated) row.generated += stat.size;
          } else row.unknown++;
        } catch { row.unknown++; }
      }
      rows.push(row);
      report.bytes += row.bytes;
      report.generated += row.generated;
      report.unknown += row.unknown;
      if (remaining < 0) break;
    }
  } catch { report.unknown++; }
  rows.sort((a, b) => b.bytes - a.bytes);
  return report;
}
