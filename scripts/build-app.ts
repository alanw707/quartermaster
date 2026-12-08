/**
 * Builds the desktop app: `bun run build:app` builds dist/qm.exe, puts it in
 * the Tauri project as the sidecar, then builds the app and its installer
 * (ADR-0009). Needs the Rust toolchain (MSVC) on PATH or in ~/.cargo/bin.
 *
 * Writes app/src-tauri/target/release/quartermaster.exe and the installer
 * app/src-tauri/target/release/bundle/nsis/Quartermaster_<version>_x64-setup.exe.
 */
import { copyFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

const root = join(import.meta.dir, "..");
const tauriDir = join(root, "app", "src-tauri");
const exe = process.platform === "win32" ? ".exe" : "";

const env = { ...process.env, PATH: [join(homedir(), ".cargo", "bin"), process.env.PATH].join(delimiter) };

function run(command: string[], cwd = root): void {
  const result = Bun.spawnSync(command, { cwd, env, stdout: "inherit", stderr: "inherit" });
  if (result.exitCode !== 0) process.exit(result.exitCode ?? 1);
}

run([process.execPath, "run", join(root, "scripts", "build.ts")]);

// Tauri looks for the sidecar as binaries/qm-<target triple>, and installs it beside the app as qm.exe.
const rustc = Bun.spawnSync(["rustc", "-vV"], { env, stderr: "inherit" });
const triple = /^host: (\S+)$/m.exec(rustc.stdout.toString())?.[1];
if (rustc.exitCode !== 0 || !triple) {
  console.error("Could not run rustc; install the Rust toolchain (https://rustup.rs) to build the app.");
  process.exit(1);
}
mkdirSync(join(tauriDir, "binaries"), { recursive: true });
copyFileSync(join(root, "dist", `qm${exe}`), join(tauriDir, "binaries", `qm-${triple}${exe}`));

run([process.execPath, "x", "tauri", "build"], join(root, "app"));
