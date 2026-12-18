import { statSync } from "node:fs";
import { tmpdir } from "node:os";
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

/**
 * A spare PowerShell. PowerShell takes about 400 ms to start (Git Bash about
 * 50), so after each PowerShell command one more is started with the same argv
 * and environment, has run the preamble, and is left waiting on its stdin; the
 * next command is written to it instead of waiting for a start. It waits in the
 * temporary folder, not a session's, so it never holds a folder someone may
 * remove (Windows does not remove a process's current folder): the command's
 * source is preceded by a move into its folder, which ends the process before
 * the command can run anywhere else if it fails. A spare runs one command at
 * most: it is taken out before it is written to. One whose argv or environment
 * differs from the command's is stopped, not used, as is one that has exited.
 * It is stopped after `SPARE_IDLE_MS` unused, when a session ends
 * (`discardSpareShells`) and when the process exits; one left behind by a crash
 * reads the end of its stdin once the pipe closes and exits without running anything.
 */
type Spare = { key: string; child: Bun.Subprocess<"pipe", "pipe", "pipe">; timer?: ReturnType<typeof setTimeout> };
let spare: Spare | undefined;
/** How long a spare waits for a command before it is stopped. */
const SPARE_IDLE_MS = 10 * 60 * 1000;
let exitHooked = false;

const spareKey = (argv: readonly string[], env: Record<string, string | undefined>) => JSON.stringify([argv, env]);

/**
 * What a spare runs while it waits: the preamble every invocation starts with, then a parse and a script block
 * running one pipeline, so PowerShell has set up its session and loaded what a command line uses (most of its
 * start, spent at the first line it reads) before any command arrives. None of it prints or leaves state a
 * command could read but the preamble's own.
 */
const SPARE_WARMUP = POWERSHELL_PREAMBLE + "\n" +
  "$null = [System.Management.Automation.Language.Parser]::ParseInput('1', [ref]$null, [ref]$null); $null = & ([scriptblock]::Create('Write-Output 1'))\n";

/** Into the command's folder, for PowerShell and for .NET; a failure ends the process before the next line is read. */
const moveInto = (cwd: string) =>
  `try { Set-Location -LiteralPath ${singleQuoted(cwd)} -ErrorAction Stop; [Environment]::CurrentDirectory = (Get-Location).ProviderPath } ` +
  `catch { [Console]::Error.WriteLine('Could not start in ' + ${singleQuoted(cwd)} + ': ' + $_); exit 1 }\n`;

function stopSpare(stopped: Spare): Promise<unknown> {
  clearTimeout(stopped.timer);
  try {
    stopped.child.kill();
  } catch {
    // Already gone.
  }
  return stopped.child.exited.catch(() => {});
}

function prepareSpare(argv: string[], env: Record<string, string | undefined>, key: string): void {
  if (spare) return;
  let child;
  try {
    child = Bun.spawn(argv, { cwd: tmpdir(), env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  } catch {
    return;
  }
  const made: Spare = { key, child };
  try {
    child.stdin.write(SPARE_WARMUP);
    void child.stdin.flush();
  } catch {
    void stopSpare(made);
    return;
  }
  // A spare never keeps the process alive.
  child.unref();
  made.timer = setTimeout(() => void discardSpareShells(), SPARE_IDLE_MS);
  (made.timer as { unref?: () => void }).unref?.();
  spare = made;
  if (!exitHooked) {
    exitHooked = true;
    process.once("exit", () => void discardSpareShells());
  }
}

/** Stop the spare shell, if one waits. Resolves once it has exited. */
export async function discardSpareShells(): Promise<void> {
  const stopped = spare;
  spare = undefined;
  if (stopped) await stopSpare(stopped);
}

/** The spare shell waiting, if any (for tests). */
export function spareShell(): { pid: number; exited: Promise<number> } | undefined {
  return spare && { pid: spare.child.pid, exited: spare.child.exited };
}

/**
 * Start `invocation` in `cwd` with the environment as it is now, its source (if any) written to stdin
 * and stdin then closed. A PowerShell invocation uses the spare when it fits, and leaves another
 * starting for the next command. Throws when the process cannot be started.
 */
export function startShell(invocation: ShellInvocation, cwd: string): Bun.Subprocess<"pipe" | "ignore", "pipe", "pipe"> {
  const env = { ...process.env };
  if (invocation.stdin === undefined) return Bun.spawn(invocation.argv, { cwd, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const key = spareKey(invocation.argv, env);
  let child: Bun.Subprocess<"pipe", "pipe", "pipe"> | undefined;
  const taken = spare;
  spare = undefined;
  if (taken) {
    // A folder that is not there fails as a fresh start fails: it cannot be started there.
    const fits = taken.key === key && taken.child.exitCode === null && !taken.child.killed &&
      invocation.stdin.startsWith(POWERSHELL_PREAMBLE + "\n") && statSync(cwd, { throwIfNoEntry: false })?.isDirectory();
    if (fits) {
      clearTimeout(taken.timer);
      child = taken.child;
      child.ref();
    } else void stopSpare(taken);
  }
  // The spare has run the preamble already: only the move into the folder and the command follow it.
  const source = child ? moveInto(cwd) + invocation.stdin.slice(POWERSHELL_PREAMBLE.length + 1) : invocation.stdin;
  child ??= Bun.spawn(invocation.argv, { cwd, env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  const stdin = child.stdin;
  if (!stdin) throw new Error("PowerShell stdin is unavailable");
  stdin.write(source);
  stdin.end();
  // The next one starts once this call is under way, not before it.
  setImmediate(() => prepareSpare(invocation.argv, env, key));
  return child;
}
