import { dirname } from "node:path";
import pkg from "../package.json";

/** Set by `bun run build` (scripts/build.ts); absent when running from source. */
declare const QM_BUILD_COMMIT: string | undefined;

/** True inside the compiled executable. */
export const COMPILED = typeof QM_BUILD_COMMIT === "string";

function sourceCommit(): string {
  try {
    const git = Bun.spawnSync(["git", "rev-parse", "--short", "HEAD"], { cwd: dirname(import.meta.dir), stderr: "ignore" });
    return (git.exitCode === 0 && git.stdout.toString().trim()) || "unknown";
  } catch {
    return "unknown";
  }
}

/** The commit this was built from (`f82abfa`, `-dirty` when built from uncommitted changes), or git's HEAD when running from source. */
export function buildCommit(): string {
  return typeof QM_BUILD_COMMIT === "string" ? QM_BUILD_COMMIT : sourceCommit();
}

/** The version and the commit it was built from, as `qm --version` prints it. */
export function versionLine(): string {
  if (typeof QM_BUILD_COMMIT === "string") return `qm ${pkg.version} (commit ${QM_BUILD_COMMIT})`;
  return `qm ${pkg.version} (commit ${sourceCommit()}, running from source)`;
}
