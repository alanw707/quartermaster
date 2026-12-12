import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { readdir, stat } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { LspAdapter } from "./adapter.ts";

/**
 * TypeScript's language adapter (milestone eleven, ticket 01; ADR-0025).
 *
 * The server is TypeScript 7's own compiler, the native port, run as a
 * language server: `tsc --lsp --stdio`. TypeScript 7 ships no tsserver; its
 * `typescript` package carries a launcher and a platform package
 * (`@typescript/typescript-<platform>-<arch>`) carries the executable. The
 * project's own TypeScript 7 is used when its node_modules has one; else the
 * one Quartermaster was installed with. That one reads a TypeScript 6 or
 * older project's tsconfig as well, so such a project still gets answers,
 * checked by TypeScript 7's rules.
 */

const LANGUAGE_IDS: Record<string, string> = {
  ".ts": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".tsx": "typescriptreact",
  ".js": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".jsx": "javascriptreact",
};

/**
 * What `workspace/configuration` answers. TypeScript 7 asks for the
 * sections "js/ts", "typescript", "javascript" and "editor". Without
 * `useAliasesForRenames: false`, renaming at an imported name renames only
 * that file's import (`areaOf as squareArea`) instead of the symbol.
 */
const SETTINGS = { "js/ts": { preferences: { useAliasesForRenames: false } } };

/** Whether the folder holds a TypeScript (or checked JavaScript) project: a tsconfig.json or jsconfig.json, or `typescript` in package.json. */
export function hasTypeScript(root: string): boolean {
  if (existsSync(path.join(root, "tsconfig.json")) || existsSync(path.join(root, "jsconfig.json"))) return true;
  try {
    const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as Record<string, Record<string, string> | undefined>;
    return ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"].some((field) => pkg[field]?.typescript !== undefined);
  } catch {
    return false;
  }
}

/** The language server found for a folder: its executable, its version, and whether it is the project's or the harness's. */
export type TypeScriptServer = { exe: string; version: string; source: "project" | "harness" };

function executable(dir: string, name: string): string {
  return path.join(dir, "lib", process.platform === "win32" ? `${name}.exe` : name);
}

function versionOf(packageDir: string): string {
  try {
    return (JSON.parse(readFileSync(path.join(packageDir, "package.json"), "utf8")) as { version?: string }).version ?? "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * The project's own TypeScript 7 executable: the platform package in the
 * nearest node_modules at or above the root that has one (a workspace
 * package's TypeScript is often hoisted to the repository's root).
 * TypeScript's native previews (`@typescript/native-preview`, `tsgo`) count too.
 */
function projectServer(root: string): TypeScriptServer | null {
  const target = `${process.platform}-${process.arch}`;
  for (let dir = path.resolve(root); ; dir = path.dirname(dir)) {
    for (const [pkg, bin] of [
      [`typescript-${target}`, "tsc"],
      [`native-preview-${target}`, "tsgo"],
    ] as const) {
      const packageDir = path.join(dir, "node_modules", "@typescript", pkg);
      const exe = executable(packageDir, bin);
      if (existsSync(exe)) return { exe, version: versionOf(packageDir), source: "project" };
    }
    if (path.dirname(dir) === dir) return null;
  }
}

/**
 * Quartermaster's own TypeScript 7, found by its launcher's `getExePath`;
 * null when it has none (a built qm.exe carries no node_modules). The
 * package's exports leave `lib/getExePath.js` out, so it is found beside
 * the package.json they do export.
 */
async function harnessServer(): Promise<TypeScriptServer | null> {
  try {
    const packageJson = fileURLToPath(import.meta.resolve("typescript/package.json"));
    const launcher = pathToFileURL(path.join(path.dirname(packageJson), "lib", "getExePath.js")).href;
    const { default: getExePath } = (await import(launcher)) as { default: () => string };
    const exe = getExePath();
    return { exe, version: versionOf(path.dirname(path.dirname(exe))), source: "harness" };
  } catch {
    return null;
  }
}

/** The server for a folder: the project's own TypeScript 7, else the harness's; null when neither exists. */
export async function findTypeScriptServer(root: string): Promise<TypeScriptServer | null> {
  return projectServer(root) ?? (await harnessServer());
}

/** The project's source files as its tsconfig (or jsconfig) names them, outside node_modules. */
async function projectFiles(root: string, exe: string): Promise<string[]> {
  const config = ["tsconfig.json", "jsconfig.json"].map((name) => path.join(root, name)).find((file) => existsSync(file));
  const inside = (file: string) => {
    const relative = path.relative(root, file);
    return !relative.startsWith("..") && !path.isAbsolute(relative) && !relative.split(path.sep).includes("node_modules");
  };
  if (!config) {
    const glob = new Bun.Glob("**/*.{ts,tsx,mts,cts}");
    const files: string[] = [];
    for await (const file of glob.scan({ cwd: root, absolute: true })) if (inside(file)) files.push(path.resolve(file));
    return files.sort();
  }
  const run = Bun.spawn([exe, "--listFilesOnly", "-p", config], { cwd: root, stdin: "ignore", stdout: "pipe", stderr: "ignore", windowsHide: true });
  const out = await new Response(run.stdout).text();
  await run.exited;
  return out
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && existsSync(line))
    .map((line) => path.resolve(line))
    .filter(inside);
}

/**
 * TypeScript's own directory watcher may run after our next request. Collect
 * local source metadata before asking it about callers, including unopened
 * files. Bound outstanding I/O and leave dependency trees and links alone.
 */
async function sourceVersions(root: string): Promise<Map<string, string>> {
  const versions = new Map<string, string>();
  const dirs = [root];
  const files: string[] = [];
  while (dirs.length) {
    const batch = dirs.splice(-16);
    await Promise.all(batch.map(async dir => {
      const entries = await readdir(dir, { withFileTypes: true });
      // A checkout can contain dozens of other Git worktrees. Their edits
      // must not invalidate this project's preview. Cargo tags its cache.
      if (dir !== root && entries.some(e => e.name === ".git" || e.name === "CACHEDIR.TAG")) return;
      for (const entry of entries) {
        if (entry.isDirectory()) {
          if (!/^(?:node_modules|\.git)$/i.test(entry.name)) dirs.push(path.join(dir, entry.name));
        } else if (entry.isFile() && /\.(?:[cm]?[tj]sx?|json)$/i.test(entry.name)) {
          files.push(path.join(dir, entry.name));
        }
      }
    }));
  }
  for (let i = 0; i < files.length; i += 32) {
    await Promise.all(files.slice(i, i + 32).map(async file => {
      const info = await stat(file, { bigint: true });
      versions.set(file, [info.ino, info.size, info.mtimeNs, info.ctimeNs].join("/"));
    }));
  }
  return versions;
}

/** The TypeScript adapter for a folder, or null when the folder holds no TypeScript. Nothing starts until its first call. */
export function typescriptAdapter(root: string): LspAdapter | null {
  if (!hasTypeScript(root)) return null;
  const resolved = path.resolve(root);
  let found: Promise<TypeScriptServer | null> | null = null;
  const server = () => (found ??= findTypeScriptServer(resolved));
  return new LspAdapter({
    language: "TypeScript",
    root: resolved,
    sourceVersions: () => sourceVersions(resolved),
    async server() {
      const ts = await server();
      if (!ts) return { unavailable: "No TypeScript 7 language server: the project has none in node_modules, and Quartermaster has none of its own." };
      return { command: [ts.exe, "--lsp", "--stdio"], root: resolved, languageIds: LANGUAGE_IDS, settings: SETTINGS };
    },
    async projectFiles() {
      const ts = await server();
      return ts ? projectFiles(resolved, ts.exe) : [];
    },
  });
}
