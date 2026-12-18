import type { ShellChoice } from "./tools/shell-types.ts";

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
 * a script block is a pattern endpoint security (Cortex XDR, AMSI) flags.
 * The trailer must see `$?` inside the script, before the call operator resets
 * it. Leave a blank line for trailing backticks. Explicit `exit N` still wins.
 * On Windows PowerShell 5.1 a top-level `Write-Error` also prints the script text.
 */
export function shellInvocation(shell: Pick<ShellChoice, "name" | "program">, command: string): ShellInvocation {
  if (shell.name === "bash") return { argv: [shell.program, "-c", command] };
  const lines = (command + "\n\n").split(/\r\n|\r|\n/).map(singleQuoted).join(",");
  // Named blocks allow no loose statements after them. Insert the check just inside the last closing brace.
  const script = [
    `$qmSource = @(${lines}) -join "\`n"`,
    "$qmAst = [System.Management.Automation.Language.Parser]::ParseInput($qmSource, [ref]$null, [ref]$null)",
    "$qmBlock = $qmAst.EndBlock; if (!$qmBlock) { $qmBlock = $qmAst.ProcessBlock }; if (!$qmBlock) { $qmBlock = $qmAst.BeginBlock }",
    "$qmAt = $qmSource.Length; if ($qmBlock -and !$qmBlock.Unnamed) { $qmAt = $qmBlock.Extent.EndOffset - 1 }",
    `& ([scriptblock]::Create($qmSource.Insert($qmAt, "\`n\`n" + ${singleQuoted(POWERSHELL_TRAILER)})))`,
  ].join("; ");
  return {
    argv: [shell.program, "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "-"],
    stdin: POWERSHELL_PREAMBLE + "\n" + script + "\n",
  };
}

/** A PowerShell verbatim string. PowerShell also ends one at a curly single quote, so those are doubled too. */
const singleQuoted = (line: string) => "'" + line.replace(/['‘’‚‛]/g, "$&$&") + "'";

// A failed cmdlet leaves the previous native exit code untouched. Match its error to the final
// command, not an earlier failure, without clearing a $LASTEXITCODE the script might read.
const POWERSHELL_TRAILER = [
  "if (-not $?) {",
  "if (!$LASTEXITCODE) { exit 1 };",
  "if ($Error.Count -and $qmBlock.Statements[-1] -is [System.Management.Automation.Language.PipelineAst]) {",
  "$where = $Error[0].InvocationInfo; $last = $qmBlock.Statements[-1].PipelineElements[-1].Extent;",
  "if ($where.ScriptLineNumber -eq $last.StartLineNumber -and $where.OffsetInLine -eq $last.StartColumnNumber) { exit 1 }",
  "}; exit $LASTEXITCODE }",
].join(" ");
