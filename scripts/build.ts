/**
 * Builds the single executable: `bun run build` writes dist/qm.exe.
 * The commit it was built from is baked in for `qm --version`.
 */
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const outfile = join(root, "dist", process.platform === "win32" ? "qm.exe" : "qm");

function git(...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], { cwd: root, stderr: "ignore" });
  return result.exitCode === 0 ? result.stdout.toString().trim() : "";
}

let commit = git("rev-parse", "--short", "HEAD") || "unknown";
if (git("status", "--porcelain")) commit += "-dirty";

const build = Bun.spawnSync(
  [
    process.execPath,
    "build",
    "--compile",
    "--define",
    `QM_BUILD_COMMIT=${JSON.stringify(commit)}`,
    join(root, "src", "cli.ts"),
    join(root, "src", "serve", "history-worker.ts"),
    "--outfile",
    outfile,
  ],
  { cwd: root, stdout: "inherit", stderr: "inherit" },
);
if (build.exitCode !== 0) process.exit(build.exitCode ?? 1);
// The extension API's types, beside the executable, for editors (milestone five, ticket 01).
const types = join(root, "dist", "quartermaster-extension.d.ts");
await Bun.write(types, Bun.file(join(root, "extensions", "quartermaster-extension.d.ts")));
console.log(`Built ${outfile} at commit ${commit}, with ${types}`);
