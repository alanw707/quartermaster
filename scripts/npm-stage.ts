/**
 * Stages the npm packages for publishing (docs/install.md):
 *
 *   bun run npm:stage [exe folder]
 *
 * Copies npm/quartermaster and npm/win32-x64 to dist/npm/, puts quartermaster.exe
 * and qm.exe (from the exe folder, by default the Tauri release build) in the
 * platform package, and stamps both with the version of package.json, which
 * `bun run version` keeps in step with the app's. Publish win32-x64 first: the
 * launcher's optionalDependency names it at the same version.
 */
import { copyFileSync, cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const exes = process.argv[2] ?? join(root, "app", "src-tauri", "target", "release");
const out = join(root, "dist", "npm");
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string };

for (const exe of ["quartermaster.exe", "qm.exe"]) {
  if (!existsSync(join(exes, exe))) {
    console.error(`${join(exes, exe)} is missing; run \`bun run build:app\` or pass the folder holding both exes.`);
    process.exit(1);
  }
}

rmSync(out, { recursive: true, force: true });
for (const name of ["quartermaster", "win32-x64"]) {
  cpSync(join(root, "npm", name), join(out, name), { recursive: true });
  copyFileSync(join(root, "LICENSE"), join(out, name, "LICENSE"));
  const file = join(out, name, "package.json");
  const pkg = JSON.parse(readFileSync(file, "utf8"));
  pkg.version = version;
  for (const dep of Object.keys(pkg.optionalDependencies ?? {})) pkg.optionalDependencies[dep] = version;
  writeFileSync(file, JSON.stringify(pkg, null, 2) + "\n");
}
for (const exe of ["quartermaster.exe", "qm.exe"]) copyFileSync(join(exes, exe), join(out, "win32-x64", exe));

console.log(`Staged ${join(out, "quartermaster")} and ${join(out, "win32-x64")} at version ${version}.`);
