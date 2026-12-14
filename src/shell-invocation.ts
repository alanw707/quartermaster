import type { ShellChoice } from "./tools/shell.ts";

// Progress bars otherwise arrive as CLIXML noise on stderr, and console output uses the system code page.
const POWERSHELL_PREAMBLE = "$ProgressPreference = 'SilentlyContinue'; [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); ";
/** Long or multiline PowerShell is streamed on stdin so the process command line stays short and inspectable. */
export const POWERSHELL_STDIN_CHARS = 2048;

export type ShellInvocation = {
  argv: string[];
  /** Source to write to the shell's stdin; undefined for normal inherited/ignored stdin. */
  stdin?: string;
};

/**
 * Build a shell process without putting complex PowerShell source on its command line.
 * Cortex XDR treats long/complex `pwsh -Command <script>` children as suspicious
 * obfuscated PowerShell and may terminate the whole causality tree. `-Command -`
 * reads the same source from stdin, preserving behavior without a command-line
 * script payload or a crash-orphaned temporary file. Short commands keep the
 * established fast inline path.
 */
export function shellInvocation(shell: Pick<ShellChoice, "name" | "program">, command: string): ShellInvocation {
  if (shell.name === "bash") return { argv: [shell.program, "-c", command] };
  if (command.length < POWERSHELL_STDIN_CHARS && !command.includes("\n")) {
    return { argv: [shell.program, "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", POWERSHELL_PREAMBLE + command] };
  }
  return {
    argv: [shell.program, "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "-"],
    stdin: POWERSHELL_PREAMBLE + "\n" + command + "\n",
  };
}
