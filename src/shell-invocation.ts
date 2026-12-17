import type { ShellChoice } from "./tools/shell.ts";

// Progress bars otherwise arrive as CLIXML noise on stderr, and console output uses the system code page.
const POWERSHELL_PREAMBLE = "$ProgressPreference = 'SilentlyContinue'; [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); ";

export type ShellInvocation = {
  argv: string[];
  /** Source to write to the shell's stdin; undefined for normal inherited/ignored stdin. */
  stdin?: string;
};

/**
 * Build a shell process without putting PowerShell source on its command line.
 * Cortex XDR can classify even short, single-line source as an obfuscated child
 * PowerShell execution and terminate the whole causality tree. `-Command -`
 * reads from stdin instead, without a command-line script payload or a
 * crash-orphaned temporary file.
 *
 * But `-Command -` reads stdin like an interactive console, line by line: a
 * statement spanning lines (`foreach`, `if`/`else`, `try`, a here-string with a
 * blank line) is skipped along with everything after it, and a `throw` does not
 * stop the script, all with exit code 0. So stdin carries one line that builds
 * the command as a single script block, base64-encoded so no quoting or line in
 * it can end that line early. The trailer runs in the script's own scope, right
 * after its last statement: when that failed, the process exits with the native
 * command's own code, or 1, as `-Command` would (`exit N` in the script still wins).
 */
export function shellInvocation(shell: Pick<ShellChoice, "name" | "program">, command: string): ShellInvocation {
  if (shell.name === "bash") return { argv: [shell.program, "-c", command] };
  const script = Buffer.from(command + "\n" + POWERSHELL_TRAILER, "utf8").toString("base64");
  return {
    argv: [shell.program, "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "-"],
    stdin:
      POWERSHELL_PREAMBLE +
      "\n& ([scriptblock]::Create([System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('" +
      script +
      "'))))\n",
  };
}

const POWERSHELL_TRAILER = "if (-not $?) { if ($LASTEXITCODE) { exit $LASTEXITCODE } exit 1 }";
