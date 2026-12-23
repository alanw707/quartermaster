import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join, parse, relative, resolve, isAbsolute } from "node:path";
import { qmHome } from "./paths.ts";

/**
 * The sandbox (ADR-0035): commands run at Windows' low integrity level, and only folders labelled low can be
 * written from there. No admin rights, no WSL. It keeps a command's writes inside the project; it hides no file
 * and closes no network. The process side is the shell host's (`lowerIntegrity`, shell-host.ts); this is the
 * folder side: which folders are opened to sandboxed commands, and where their temporary files and caches go.
 */

/** Why the sandbox cannot be used for a folder or a session. A command that asked for it is then not run. */
export class SandboxError extends Error {}

/** Quartermaster's own folder for sandboxed commands: their temporary files and package caches. */
const sandboxHome = () => join(qmHome(), "sandbox");
/** The folders opened, so each is set up once and can be closed again. */
const statePath = () => join(qmHome(), "sandbox.json");

/** `born`: when the folder was made, so another made later under the same name is set up too. `granted`: the user was given full control of the folder to set its label, and had none of their own before. */
type Opened = { folder: string; born: number; granted: boolean };

const bornAt = (folder: string) => Math.round(statSync(folder).birthtimeMs);
/** Set up, and still the folder that was. */
const stands = (each: Opened) => existsSync(each.folder) && bornAt(each.folder) === each.born;

const key = (folder: string) => resolve(folder).toLowerCase();

export function openedFolders(): Opened[] {
  try {
    const read = JSON.parse(readFileSync(statePath(), "utf8")) as { opened?: unknown };
    return Array.isArray(read.opened) ? read.opened.filter((each): each is Opened => typeof (each as Opened)?.folder === "string") : [];
  } catch {
    return [];
  }
}

function save(opened: Opened[]): void {
  mkdirSync(qmHome(), { recursive: true });
  const next = `${statePath()}.${process.pid}`;
  writeFileSync(next, JSON.stringify({ opened }, null, 2) + "\n");
  renameSync(next, statePath());
}

/** `outer` is `inner` or holds it. */
function holds(outer: string, inner: string): boolean {
  const path = relative(key(outer), key(inner));
  return path === "" || (!path.startsWith("..") && !isAbsolute(path));
}

/** Why `folder` must never be opened: with it would go what the sandbox is there to keep. */
export function neverOpened(folder: string): string | undefined {
  if (parse(resolve(folder)).root.toLowerCase() === key(folder)) return "it is a whole drive";
  const kept: [string | undefined, string][] = [
    [homedir(), "your user folder"], [qmHome(), "Quartermaster's own folder"],
    [process.env.SystemRoot, "Windows"], [process.env.ProgramFiles, "your programs"], [process.env["ProgramFiles(x86)"], "your programs"],
  ];
  for (const [path, what] of kept) if (path && holds(folder, path)) return `it holds ${what}`;
  for (const path of [process.env.SystemRoot, process.env.ProgramFiles, process.env["ProgramFiles(x86)"]]) if (path && holds(path, folder)) return "it is part of the system";
  return undefined;
}

async function icacls(...args: string[]): Promise<{ ok: boolean; text: string }> {
  const run = Bun.spawn([join(process.env.SystemRoot ?? "C:\\Windows", "System32", "icacls.exe"), ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true });
  const [out, err, code] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited]);
  return { ok: code === 0, text: (out + err).trim() };
}

const userName = () => (process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\${userInfo().username}` : userInfo().username);

/** Label `folder` low, for itself and for all that is or will be in it: Windows passes the label down by itself. */
async function label(folder: string): Promise<Opened> {
  const user = userName();
  const before = await icacls(folder);
  if (!before.ok) throw new SandboxError(`The sandbox could not read the permissions of ${folder}: ${before.text}`);
  // An entry of the user's own, not one inherited: then it is not Quartermaster's to take away again.
  const own = before.text.split("\n").some((line) => line.toLowerCase().includes(`${user.toLowerCase()}:(`) && !line.includes("(I)"));
  // Setting a label takes the right to change a file's owner, which a project folder often does not give.
  const granted = await icacls(folder, "/grant", `${user}:(OI)(CI)F`);
  const labelled = granted.ok ? await icacls(folder, "/setintegritylevel", "(OI)(CI)L") : granted;
  if (!labelled.ok) throw new SandboxError(`The sandbox could not open ${folder} to commands: ${labelled.text}`);
  return { folder: resolve(folder), born: bornAt(folder), granted: !own };
}

/** The git folder commits are written to, when it is outside `cwd`: a worktree's, or that of a repository `cwd` is a part of. */
async function gitFolder(cwd: string): Promise<string | undefined> {
  try {
    const run = Bun.spawn(["git", "-C", cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"], { stdin: "ignore", stdout: "pipe", stderr: "ignore", windowsHide: true });
    const [out, code] = await Promise.all([new Response(run.stdout).text(), run.exited]);
    const folder = out.trim();
    return code === 0 && folder && !holds(cwd, folder) ? resolve(folder) : undefined;
  } catch {
    return undefined;
  }
}

/** Being opened, or open, in this process. */
const opening = new Map<string, Promise<void>>();
/** One at a time: each reads the list, then writes it. */
let last: Promise<unknown> = Promise.resolve();

async function open(folder: string): Promise<void> {
  const problem = neverOpened(folder);
  if (problem) throw new SandboxError(`The sandbox cannot be used in ${folder}: ${problem}. Work in a project's own folder, or switch the sandbox off in Settings.`);
  if (openedFolders().some((each) => holds(each.folder, folder) && stands(each))) return;
  const opened = await label(folder);
  save([...openedFolders().filter((each) => key(each.folder) !== key(folder)), opened]);
}

/**
 * Let sandboxed commands write in `cwd`, in the git folder it commits to, and in Quartermaster's own folder for
 * them. A folder is set up once: some seconds for a large one. Rejects with a `SandboxError` when it cannot be.
 */
export function openFor(cwd: string): Promise<void> {
  const known = opening.get(key(cwd));
  if (known) return known;
  const made = (last = last.catch(() => {}).then(async () => {
    if (process.platform !== "win32") throw new SandboxError("The sandbox works on Windows only. Switch it off in Settings.");
    sandboxEnv();
    const own = key(sandboxHome());
    if (!openedFolders().some((each) => key(each.folder) === own && stands(each))) save([...openedFolders().filter((each) => key(each.folder) !== own), await label(sandboxHome())]);
    await open(cwd);
    const git = await gitFolder(cwd);
    if (git) await open(git);
  })) as Promise<void>;
  opening.set(key(cwd), made);
  // Tried again at the next command.
  made.catch(() => opening.delete(key(cwd)));
  return made;
}

/** Take the label off `folder` again. Its files stay as they are. */
export async function closeFolder(folder: string): Promise<boolean> {
  const opened = openedFolders();
  const found = opened.find((each) => key(each.folder) === key(folder));
  if (!found) return false;
  if (existsSync(found.folder)) {
    const closed = await icacls(found.folder, "/setintegritylevel", "(OI)(CI)M");
    if (!closed.ok) throw new SandboxError(`Could not close ${found.folder}: ${closed.text}`);
    if (found.granted) await icacls(found.folder, "/remove:g", userName());
  }
  save(opened.filter((each) => each !== found));
  opening.clear();
  return true;
}

/** Where tools keep what they download: outside every project, so refused, unless each is told to use the sandbox's own folder. */
const CACHES: Record<string, string> = {
  BUN_INSTALL_CACHE_DIR: "bun", npm_config_cache: "npm", npm_config_store_dir: "pnpm", YARN_CACHE_FOLDER: "yarn", PIP_CACHE_DIR: "pip", UV_CACHE_DIR: "uv",
  CARGO_HOME: "cargo", GOCACHE: "go-build", GOMODCACHE: "go-mod", NUGET_PACKAGES: "nuget", GRADLE_USER_HOME: "gradle", XDG_CACHE_HOME: "cache",
};

/** What a sandboxed command's environment changes: its temporary folder and its tools' caches. The folders are made here. */
export function sandboxEnv(): Record<string, string> {
  const temp = join(sandboxHome(), "temp");
  mkdirSync(temp, { recursive: true });
  return { TEMP: temp, TMP: temp, ...Object.fromEntries(Object.entries(CACHES).map(([name, folder]) => [name, join(sandboxHome(), "caches", folder)])) };
}

/** Said after a refusal, so the model does not look for another cause. */
export const sandboxNote = (cwd: string) =>
  `[Commands in this session are sandboxed: they can write only in ${cwd} and in the temporary folder, and Git Bash and Git hooks may not run. If this was refused for writing elsewhere, or for a hook, do not work around it: do it inside the project, or tell the developer what needs to be done outside it.]`;
export const looksRefused = (output: string) => /denied|EPERM|EACCES|not permitted|UnauthorizedAccess|0xC0000022|Win32 error 5\b/i.test(output);
