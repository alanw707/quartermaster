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
 * the command as a single script block from its lines, each a single-quoted
 * string, so no quote or line in it can end that line early. Not base64: decoding
 * a script block is a pattern endpoint security (Cortex XDR, AMSI) flags. The trailer runs in the script's own scope, right
 * after its last statement, behind a blank line so a trailing backtick cannot
 * join it to that statement. When the last statement failed, the process exits
 * with `$LASTEXITCODE` if set, else 1 (`exit N` in the script still wins). Unlike
 * `-Command`, which only exits 0 or 1, a native command's own code is kept; and a
 * failed cmdlet after an earlier failed native command reuses that command's code.
 * On Windows PowerShell 5.1 a top-level `Write-Error` also prints the script text.
 */
export function shellInvocation(shell: Pick<ShellChoice, "name" | "program">, command: string): ShellInvocation {
  if (shell.name === "bash") return { argv: [shell.program, "-c", command] };
  const lines = (command + "\n\n" + POWERSHELL_TRAILER).split(/\r\n|\r|\n/).map(singleQuoted).join(",");
  return {
    argv: [shell.program, "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "-"],
    stdin: POWERSHELL_PREAMBLE + "\n& ([scriptblock]::Create((@(" + lines + ") -join \"`n\")))\n",
  };
}

/** A PowerShell verbatim string. PowerShell also ends one at a curly single quote, so those are doubled too. */
const singleQuoted = (line: string) => "'" + line.replace(/['‘’‚‛]/g, "$&$&") + "'";

const POWERSHELL_TRAILER = "if (-not $?) { if ($LASTEXITCODE) { exit $LASTEXITCODE } exit 1 }";
