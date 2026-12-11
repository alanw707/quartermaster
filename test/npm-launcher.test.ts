import { afterEach, beforeEach, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * The npm launcher package's side of self-update (npm/quartermaster/bin):
 * `installEnv` tells the exes how they were installed, and `update.js`, the
 * detached helper, waits for the app to close, runs npm and reopens the app.
 * npm here is a fake (QM_UPDATE_NPM, a script run by node), and the launcher
 * a scratch copy, so nothing is installed or opened. Run with node, as npm's
 * shims run them.
 */

const BIN = join(import.meta.dir, "..", "npm", "quartermaster", "bin");
const NODE = Bun.which("node");

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "qm-launcher-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** The launcher package laid out at `<folder>/node_modules/@alanw707/quartermaster`, at version 0.2.0; its bin. */
function launcherAt(folder: string): string {
  const pkg = join(folder, "node_modules", "@alanw707", "quartermaster");
  mkdirSync(join(pkg, "bin"), { recursive: true });
  for (const file of ["exes.js", "update.js", "npm.js"]) copyFileSync(join(BIN, file), join(pkg, "bin", file));
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@alanw707/quartermaster", version: "0.2.0" }));
  return join(pkg, "bin");
}

/** `installEnv()` as the launcher in `bin` computes it, run in node. */
function installEnvOf(bin: string): Record<string, string> {
  const out = Bun.spawnSync([NODE!, "-e", `process.stdout.write(JSON.stringify(require(${JSON.stringify(join(bin, "exes.js"))}).installEnv()))`]);
  if (out.exitCode !== 0) throw new Error(out.stderr.toString());
  return JSON.parse(out.stdout.toString());
}

test.skipIf(!NODE)("a global install is named npm, with its prefix (where npm put the shims), version, bin and node", () => {
  const prefix = join(root, "global");
  const bin = launcherAt(prefix);
  writeFileSync(join(prefix, "quartermaster.cmd"), "");
  const env = installEnvOf(bin);
  expect(env).toMatchObject({ QM_INSTALL: "npm", QM_INSTALL_VERSION: "0.2.0", QM_INSTALL_PREFIX: prefix, QM_INSTALL_LAUNCHER: bin });
  expect(env.QM_INSTALL_NODE!.toLowerCase()).toEndWith("node.exe");
});

test.skipIf(!NODE)("npx's cache is npx, and a project's node_modules is npm-local; neither has a prefix", () => {
  const npx = installEnvOf(launcherAt(join(root, "npm-cache", "_npx", "0123abcd")));
  expect(npx.QM_INSTALL).toBe("npx");
  expect(npx.QM_INSTALL_PREFIX).toBeUndefined();
  const local = installEnvOf(launcherAt(join(root, "project")));
  expect(local.QM_INSTALL).toBe("npm-local");
  expect(local.QM_INSTALL_PREFIX).toBeUndefined();
});

// ------------------------------------------------------------------ update.js

type Run = { result: any; log: string; npm: any; relaunched: boolean };

/**
 * Run update.js for version 0.3.0 against a fake npm that writes down its
 * arguments, and whether the waited-for process was still alive, then exits
 * with `npmExit`. Like npm, it puts the platform package, with both exes, in the launcher's
 * node_modules, unless `platform` is false (npm skipping an optional dependency it cannot fetch). The relaunched "app" is a quartermaster.js that writes a marker.
 */
async function runHelper(options: { npmExit?: number; wait?: number[]; version?: string; platform?: boolean } = {}): Promise<Run> {
  const prefix = join(root, "global");
  const bin = launcherAt(prefix);
  writeFileSync(join(bin, "quartermaster.js"), `require("node:fs").writeFileSync(${JSON.stringify(join(root, "relaunched"))}, "yes");\n`);
  const npm = join(root, "fake-npm.js");
  writeFileSync(
    npm,
    `const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
     const waited = (process.env.FAKE_WAIT || "").split(",").filter(Boolean).map(Number);
     require("node:fs").writeFileSync(${JSON.stringify(join(root, "npm.json"))}, JSON.stringify({ argv: process.argv.slice(2), alive: waited.some(alive) }));
     const platformDir = ${JSON.stringify(join(bin, "..", "node_modules", "@alanw707", `quartermaster-${process.platform}-${process.arch}`))};
     if (${options.platform ?? true}) {
       require("node:fs").mkdirSync(platformDir, { recursive: true });
       require("node:fs").writeFileSync(require("node:path").join(platformDir, "package.json"), JSON.stringify({ version: ${JSON.stringify(options.version ?? "0.3.0")} }));
       for (const exe of ["qm.exe", "quartermaster.exe"]) require("node:fs").writeFileSync(require("node:path").join(platformDir, exe), "");
     }
     console.log("npm says hello");
     process.exit(${options.npmExit ?? 0});\n`,
  );
  const wait = options.wait ?? [];
  const result = join(root, "home", "update.json");
  const log = join(root, "home", "update.log");
  const helper = Bun.spawn(
    [NODE!, join(bin, "update.js"), "--version", options.version ?? "0.3.0", "--prefix", prefix, "--launcher", bin, "--wait", wait.join(","), "--result", result, "--log", log],
    { cwd: root, env: { ...process.env, QM_UPDATE_NPM: npm, FAKE_WAIT: wait.join(",") }, stdout: "ignore", stderr: "pipe" },
  );
  const code = await helper.exited;
  if (code !== 0) throw new Error(`update.js exited ${code}: ${await new Response(helper.stderr).text()}`);
  for (let i = 0; i < 100 && !(await Bun.file(join(root, "relaunched")).exists()); i++) await Bun.sleep(50);
  const read = (file: string) => (Bun.file(file).size ? JSON.parse(readFileSync(file, "utf8")) : undefined);
  return {
    result: read(result),
    log: readFileSync(log, "utf8"),
    npm: await Bun.file(join(root, "npm.json")).exists() ? read(join(root, "npm.json")) : undefined,
    relaunched: await Bun.file(join(root, "relaunched")).exists(),
  };
}

test.skipIf(!NODE)("update.js waits for the app to exit, installs the version into the same prefix, and reopens the app", async () => {
  const app = Bun.spawn([process.execPath, "-e", "await Bun.sleep(1500)"]);
  const run = await runHelper({ wait: [app.pid] });
  expect(run.npm.alive).toBe(false);
  expect(run.npm.argv).toEqual(["install", "-g", "--prefer-online", "--prefix", join(root, "global"), "@alanw707/quartermaster@0.3.0"]);
  expect(run.result).toMatchObject({ version: "0.3.0", ok: true });
  expect(run.log).toContain("npm says hello");
  expect(run.relaunched).toBe(true);
});

test.skipIf(!NODE)("when npm fails, update.js says so in the result and reopens the old version", async () => {
  const run = await runHelper({ npmExit: 1 });
  expect(run.result).toMatchObject({ version: "0.3.0", ok: false, message: "npm install exited with code 1" });
  expect(run.log).toContain("npm says hello");
  expect(run.relaunched).toBe(true);
});

test.skipIf(!NODE)("when npm exits 0 but skips the platform package, update.js reports a failure, not an update", async () => {
  const run = await runHelper({ platform: false });
  expect(run.result).toMatchObject({ version: "0.3.0", ok: false });
  expect(run.result.message).toContain(`@alanw707/quartermaster-${process.platform}-${process.arch}`);
  expect(run.relaunched).toBe(true);
});

test.skipIf(!NODE)("update.js refuses a version that is not one, running nothing", async () => {
  const run = await runHelper({ version: "0.3.0 && calc" });
  expect(run.npm).toBeUndefined();
  expect(run.result).toMatchObject({ ok: false });
  expect(run.relaunched).toBe(true);
});
