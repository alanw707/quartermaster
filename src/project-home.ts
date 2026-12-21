import { existsSync, statSync } from "node:fs";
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
    // reg.exe writes in the console's code page, so a path with an accent can be misread and seem not to exist.
    return isFolder(path) ? path : askedInUtf8();
  } catch {
    return undefined;
  }
}

/** The same answer from Windows PowerShell, in UTF-8: right for every path, but slower to start than reg.exe. */
function askedInUtf8(): string | undefined {
  const ask = "[Console]::OutputEncoding = [Text.Encoding]::UTF8; [Environment]::GetFolderPath('MyDocuments')";
  const asked = Bun.spawnSync(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", ask], { stdin: "ignore", stdout: "pipe", stderr: "ignore", windowsHide: true, timeout: 10_000 });
  const path = asked.stdout.toString().replace(/^\uFEFF/, "").trim();
  return isFolder(path) ? path : undefined;
}

const isFolder = (path: string | undefined): path is string => !!path && existsSync(path) && statSync(path).isDirectory();
