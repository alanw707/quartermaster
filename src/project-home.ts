import { existsSync, mkdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { samePath } from "./workspace.ts";
import type { Settings } from "./settings.ts";

/**
 * The folder a session works in when no project is chosen: the user's `projectFolder` setting, else
 * `Quartermaster` in their Documents. It is a project like any other, with tools, memory and rules;
 * it is made when the first session starts there, never before.
 */
export function defaultProjectFolder(settings: Settings): string {
  // The override keeps tests out of the real Documents, as QM_HOME does for Quartermaster's own files.
  return settings.projectFolder ?? process.env.QM_PROJECT_HOME ?? join(documents(), "Quartermaster");
}

/** Whether `cwd` is the default folder and has still to be made. Any other missing folder is a mistake, not a request. */
export function makesDefaultFolder(cwd: string, settings: Settings): boolean {
  return samePath(cwd, defaultProjectFolder(settings)) && !existsSync(cwd);
}

/** Make the default folder when `cwd` names it and it is not there yet. Throws the file system's error. */
export function ensureDefaultFolder(cwd: string, settings: Settings): void {
  if (makesDefaultFolder(cwd, settings)) mkdirSync(cwd, { recursive: true });
}

let found: string | undefined;

/** The user's Documents. Windows can move it (to OneDrive or another drive), so the registry is asked there. */
function documents(): string {
  return (found ??= movedDocuments() ?? join(homedir(), "Documents"));
}

function movedDocuments(): string | undefined {
  if (process.platform !== "win32") return undefined;
  try {
    const key = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders";
    const asked = Bun.spawnSync(["reg.exe", "query", key, "/v", "Personal"], { stdout: "pipe", stderr: "ignore", windowsHide: true, timeout: 5_000 });
    const value = /Personal\s+REG_(?:EXPAND_)?SZ\s+(.+)/.exec(asked.stdout.toString())?.[1]?.trim();
    const path = value?.replace(/%([^%]+)%/g, (whole, name: string) => process.env[name] ?? whole);
    // reg.exe writes in the console's code page: a path misread that way does not exist, and is not used.
    return path && existsSync(path) && statSync(path).isDirectory() ? path : undefined;
  } catch {
    return undefined;
  }
}
