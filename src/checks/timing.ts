import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { qmHome } from "../paths.ts";
import type { CheckConfig } from "./config.ts";

// Only the duration goes on disk. A different project, command, viewport
// or set of required checks has no history. Optional checks are excluded.
function key(cwd: string, checks: readonly CheckConfig[]): string {
  return createHash("sha256").update(JSON.stringify([cwd, checks])).digest("hex");
}

export function slowBaseline(cwd: string, checks: readonly CheckConfig[], home = qmHome()): number | undefined {
  try {
    const ms = Number(readFileSync(join(home, "check-times", key(cwd, checks)), "utf8"));
    return Number.isSafeInteger(ms) && ms >= 120_000 ? ms : undefined;
  } catch {
    return undefined;
  }
}

export function rememberBaseline(cwd: string, checks: readonly CheckConfig[], ms: number, home = qmHome()): void {
  if (!checks.length || !Number.isFinite(ms)) return;
  try {
    const dir = join(home, "check-times");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, key(cwd, checks)), String(Math.round(ms)));
  } catch {
    // A disposable timing hint cannot invalidate the recorded check results.
  }
}
