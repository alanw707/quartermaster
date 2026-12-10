import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/**
 * Find Git Bash, the `bash` of Git for Windows, for the shell setting
 * `"bash"`. Undefined when it is not there.
 *
 * In order:
 *   1. `QM_GIT_BASH`, the full path of a `bash.exe`, when set (used as given, or not at all);
 *   2. the folder `git --exec-path` names, for the `git` on PATH;
 *   3. Git for Windows' `InstallPath` in the registry (machine, then user);
 *   4. the default install folders.
 *
 * The `bash` on PATH is not asked: on Windows that is often WSL's, which runs
 * in another system. Elsewhere, the `bash` on PATH is Git Bash's stand-in.
 */
export function findGitBash(env: Record<string, string | undefined> = process.env): string | undefined {
  const given = env.QM_GIT_BASH;
  if (given !== undefined && given !== "") return existsSync(given) ? resolve(given) : undefined;
  if (process.platform !== "win32") return Bun.which("bash") ?? undefined;

  const fromRoot = (root: string | undefined) => {
    if (!root) return undefined;
    const bash = join(root, "bin", "bash.exe");
    return existsSync(bash) ? bash : undefined;
  };
  return (
    fromRoot(gitRootFromExecPath()) ??
    fromRoot(installPathFromRegistry("HKLM")) ??
    fromRoot(installPathFromRegistry("HKCU")) ??
    [env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA && join(env.LOCALAPPDATA, "Programs")]
      .filter((folder): folder is string => !!folder)
      .map((folder) => fromRoot(join(folder, "Git")))
      .find((bash) => bash !== undefined)
  );
}

/** The install folder of the `git` on PATH: `git --exec-path` is `<root>/<mingw64>/libexec/git-core`. */
function gitRootFromExecPath(): string | undefined {
  if (!Bun.which("git")) return undefined;
  try {
    const result = Bun.spawnSync(["git", "--exec-path"], { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
    const execPath = result.stdout.toString().trim();
    if (result.exitCode !== 0 || execPath === "") return undefined;
    return dirname(dirname(dirname(resolve(execPath))));
  } catch {
    return undefined;
  }
}

/** Git for Windows' install folder, as its installer writes it to the registry. */
function installPathFromRegistry(hive: "HKLM" | "HKCU"): string | undefined {
  try {
    const result = Bun.spawnSync(["reg", "query", `${hive}\\SOFTWARE\\GitForWindows`, "/v", "InstallPath"], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
    });
    if (result.exitCode !== 0) return undefined;
    return /InstallPath\s+REG_\w+\s+(.+)/.exec(result.stdout.toString())?.[1]?.trim();
  } catch {
    return undefined;
  }
}
