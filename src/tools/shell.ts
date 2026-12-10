import type { AgentTool } from "@mariozechner/pi-agent-core";
import { Type } from "@mariozechner/pi-ai";
import type { ShellName } from "../settings.ts";
import type { ToolContext } from "./context.ts";
import { findGitBash } from "./git-bash.ts";

/**
 * The shell the shell tool runs commands in, chosen once when the session
 * starts from the `shell` setting.
 */
export type ShellChoice = {
  /** The setting's value. */
  name: ShellName;
  /** What is started: `pwsh`, `powershell`, or the full path of Git Bash's `bash.exe`. */
  program: string;
  /** What the session record's `session_start.shell` says: `pwsh`, `powershell` or `bash`. */
  recorded: string;
  /** The shell's name for people and the model: "PowerShell" or "Git Bash" (for the system prompt's `{{shell}}`). */
  label: string;
};

/**
 * PowerShell: PowerShell 7 (`pwsh`) when it is on PATH, otherwise
 * Windows PowerShell 5.1 (`powershell`), which every Windows machine has.
 */
export function shellProgram(): string {
  return Bun.which("pwsh") ? "pwsh" : "powershell";
}

/** The message when `shell` is `"bash"` and Git Bash is not there: what to install or set. */
export const GIT_BASH_NOT_FOUND =
  'is "bash", but Git Bash was not found. Install Git for Windows (https://git-scm.com/downloads/win), ' +
  'set QM_GIT_BASH to the full path of its bash.exe, or set "shell" to "powershell".';

/**
 * Resolve the `shell` setting to the program to run. Undefined for `bash`
 * when Git Bash cannot be found.
 */
export function chooseShell(name: ShellName, env: Record<string, string | undefined> = process.env): ShellChoice | undefined {
  if (name === "bash") {
    const bash = findGitBash(env);
    return bash ? { name, program: bash, recorded: "bash", label: "Git Bash" } : undefined;
  }
  const program = shellProgram();
  return { name, program, recorded: program, label: "PowerShell" };
}

// Progress bars would otherwise arrive as CLIXML noise on stderr, and output
// in the console's code page instead of UTF-8.
const PREAMBLE = "$ProgressPreference = 'SilentlyContinue'; [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); ";

/** The command line that runs one command in the chosen shell. */
function commandLine(shell: ShellChoice, command: string): string[] {
  if (shell.name === "bash") return [shell.program, "-c", command];
  return [shell.program, "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", PREAMBLE + command];
}

/** Kill a process and everything it started. On Windows, killing the shell alone leaves its children running. */
export function killProcessTree(pid: number): void {
  if (process.platform === "win32") {
    Bun.spawnSync(["taskkill", "/PID", String(pid), "/T", "/F"], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
    return;
  }
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}

function parametersFor(shell: ShellChoice) {
  return Type.Object({
    command: Type.String({ description: shell.name === "bash" ? "The bash command to run." : "The PowerShell command to run." }),
  });
}

export function shellTool(context: ToolContext, shell: ShellChoice): AgentTool<ReturnType<typeof parametersFor>> {
  return {
    name: "shell",
    label: "Shell",
    description: `Run a command in ${shell.label} in the session's folder and return its output and exit code.`,
    parameters: parametersFor(shell),
    async execute(_id, { command }, signal) {
      if (signal?.aborted) throw new Error("The command was interrupted before it started.");
      let child;
      try {
        child = Bun.spawn(commandLine(shell, command), {
          cwd: context.cwd,
          // Never the session's own stdin: a command must not swallow the developer's next line.
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
        });
      } catch (error) {
        throw new Error(`Could not start ${shell.program}: ${error instanceof Error ? error.message : String(error)}`);
      }
      const pid = child.pid;
      const onAbort = () => killProcessTree(pid);
      signal?.addEventListener("abort", onAbort, { once: true });
      try {
        const [stdout, stderr, exitCode] = await Promise.all([
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
          child.exited,
        ]);
        if (signal?.aborted) throw new Error("The command was interrupted and its processes were stopped.");
        // The exit code comes first so the output cap, which keeps the start, never cuts it off.
        let text = `Exit code: ${exitCode}\n`;
        if (stdout) text += `\n${stdout}`;
        if (stderr) text += `\n[stderr]\n${stderr}`;
        if (!stdout && !stderr) text += "\n(no output)";
        return { content: [{ type: "text", text }], details: { exitCode } };
      } finally {
        signal?.removeEventListener("abort", onAbort);
      }
    },
  };
}
