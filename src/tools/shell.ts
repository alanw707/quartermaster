import type { AgentTool } from "@mariozechner/pi-agent-core";
import { Type } from "@mariozechner/pi-ai";
import type { ToolContext } from "./context.ts";

const parameters = Type.Object({
  command: Type.String({ description: "The PowerShell command to run." }),
});

/**
 * The shell is PowerShell: PowerShell 7 (`pwsh`) when it is on PATH, otherwise
 * Windows PowerShell 5.1 (`powershell`), which every Windows machine has.
 * The choice is made once per session and written to the session record.
 */
export function shellProgram(): string {
  return Bun.which("pwsh") ? "pwsh" : "powershell";
}

// Progress bars would otherwise arrive as CLIXML noise on stderr, and output
// in the console's code page instead of UTF-8.
const PREAMBLE = "$ProgressPreference = 'SilentlyContinue'; [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); ";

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

export function shellTool(context: ToolContext, program = shellProgram()): AgentTool<typeof parameters> {
  return {
    name: "shell",
    label: "Shell",
    description: "Run a command in PowerShell in the session's folder and return its output and exit code.",
    parameters,
    async execute(_id, { command }, signal) {
      if (signal?.aborted) throw new Error("The command was interrupted before it started.");
      let child;
      try {
        child = Bun.spawn([program, "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", PREAMBLE + command], {
          cwd: context.cwd,
          // Never the session's own stdin: a command must not swallow the developer's next line.
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
        });
      } catch (error) {
        throw new Error(`Could not start ${program}: ${error instanceof Error ? error.message : String(error)}`);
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
