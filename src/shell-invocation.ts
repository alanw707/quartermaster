import { statSync } from "node:fs";
import { tmpdir } from "node:os";
import { openFor, sandboxEnv } from "./sandbox.ts";
import { startProcess, type ShellProcess } from "./shell-process.ts";
import type { ShellChoice } from "./tools/shell-types.ts";

// Progress bars otherwise arrive as CLIXML noise on stderr, and console output uses the system code page.
const POWERSHELL_PREAMBLE = "$ProgressPreference = 'SilentlyContinue'; [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); ";

export type ShellInvocation = {
  argv: string[];
  /** Source to write to the shell's stdin; undefined for normal inherited/ignored stdin. */
  stdin?: string;
  /** Run in the sandbox (ADR-0035). */
  sandbox?: true;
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
export function shellInvocation(shell: Pick<ShellChoice, "name" | "program" | "sandbox">, command: string): ShellInvocation {
  // Git Bash shares memory between its processes in a way the sandbox refuses on many computers: sessions with both never start (session-facts.ts).
  if (shell.name === "bash" && shell.sandbox) throw new Error("Git Bash cannot run in the sandbox.");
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
    ...(shell.sandbox ? { sandbox: true as const } : {}),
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
 * 50), so as a turn starts and after each PowerShell command one more is started with the same argv
 * and environment, has run the preamble, and is left waiting on its stdin; the
 * next command is written to it instead of waiting for a start. It waits in the
 * temporary folder, not a session's, so it never holds a folder someone may
 * remove (Windows does not remove a process's current folder): the command's
 * source is preceded by a move into its folder, which ends the process before
 * the command can run anywhere else if it fails. A spare runs one command at
 * most: it is taken out before it is written to. One whose argv or environment
 * differs from the command's is stopped, not used, as is one that has exited.
 * It is stopped after `SPARE_IDLE_MS` unused, when the last session using them ends
 * (`releaseShells`) and when the process exits; one left behind by a crash
 * reads the end of its stdin once the pipe closes and exits without running anything.
 */
type Spare = { key: string; process: Promise<ShellProcess>; timer?: ReturnType<typeof setTimeout>; late?: ReturnType<typeof setTimeout> };
/** The PowerShells waiting, oldest first. */
let spares: Spare[] = [];
/** How long a spare waits for a command before it is stopped. */
const SPARE_IDLE_MS = 10 * 60 * 1000;
/** A start longer than this was held up by the system. */
const SLOW_START_MS = 1000;
/**
 * How many are kept waiting while starts are held up: enough for the commands one reply asks for. Otherwise one,
 * as another is ready before the next command.
 */
const SLOW_SPARES = 3;
/** Two at first: how long a start takes here is not known yet, and a second one begun only once the first is late comes too late. */
let wanted = 2;
/** The pids of spares waiting, stopped at once as qm exits. */
const waitingPids = new Set<number>();
let exitHooked = false;
const spareKey = (argv: readonly string[], env: Record<string, string | undefined>, sandbox: boolean) => JSON.stringify([argv, env, sandbox]);
/** The environment as it is now, with the sandbox's own folders in it when it is for that. */
const environment = (sandbox: boolean): Record<string, string | undefined> => ({ ...process.env, ...(sandbox ? sandboxEnv() : {}) });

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

async function stopSpare(stopped: Spare): Promise<void> {
  clearTimeout(stopped.timer);
  // Not wanted any more: its slow start asks for no others.
  clearTimeout(stopped.late);
  try {
    const process = await stopped.process;
    waitingPids.delete(process.pid);
    // Its exit is waited for, so the host must be heard until then.
    process.hold(true);
    process.kill();
    await process.exited;
  } catch {
    // It never started, or the host has gone.
  }
}

/** Start PowerShells until as many wait as are wanted, all of one kind. */
function prepareSpares(argv: string[], env: Record<string, string | undefined>, key: string, sandbox: boolean): void {
  for (const other of spares.filter((each) => each.key !== key)) discard(other);
  while (spares.length < wanted) prepareSpare(argv, env, key, sandbox);
}

/** Its idle time starts over. */
function keepWaiting(one: Spare): void {
  clearTimeout(one.timer);
  one.timer = setTimeout(() => discard(one), SPARE_IDLE_MS);
  (one.timer as { unref?: () => void }).unref?.();
}

function discard(one: Spare): void {
  spares = spares.filter((each) => each !== one);
  void stopSpare(one);
}

function prepareSpare(argv: string[], env: Record<string, string | undefined>, key: string, sandbox: boolean): void {
  const started: Promise<ShellProcess> = startProcess(argv, tmpdir(), env, sandbox).then((process) => {
    process.write(SPARE_WARMUP, false);
    waitingPids.add(process.pid);
    void process.exited.catch(() => {}).then(() => waitingPids.delete(process.pid));
    // A spare never keeps the process alive.
    process.hold(false);
    noteStart(process.startMs);
    return process;
  });
  const made: Spare = { key, process: started };
  spares.push(made);
  // Still starting after a second: it is held up, and more are started now, not once it is ready, which may be too late.
  made.late = setTimeout(() => {
    noteStart(SLOW_START_MS);
    prepareSpares(argv, env, key, sandbox);
  }, SLOW_START_MS);
  (made.late as { unref?: () => void }).unref?.();
  void started.catch(() => {}).then(() => clearTimeout(made.late));
  // One that cannot start is forgotten: the next command starts its own, and says why it cannot.
  started.catch(() => { spares = spares.filter((each) => each !== made); });
  keepWaiting(made);
  if (!exitHooked) {
    exitHooked = true;
    process.once("exit", () => {
      for (const pid of waitingPids) try { process.kill(pid, "SIGKILL"); } catch { /* gone */ }
    });
  }
}

/** The system's hold on starts comes and goes: more are kept waiting while it lasts. */
function noteStart(ms: number): void {
  wanted = ms >= SLOW_START_MS ? SLOW_SPARES : 1;
}

/** Stop the spare shells that wait. Resolves once they have exited. */
export async function discardSpareShells(): Promise<void> {
  const stopped = spares;
  spares = [];
  await Promise.all(stopped.map(stopSpare));
}

/** The spare shell waiting, if any (for tests). */
export async function spareShell(): Promise<{ pid: number; exited: Promise<number> } | undefined> {
  return spares[0]?.process.catch(() => undefined);
}

/** Who has asked for a shell to be ready: the spares are shared by every session in this process, so one that ends leaves them to the others. */
const users = new Set<object>();

/** `user` needs no shell any more. The last one to say so stops those that wait. */
export function releaseShells(user: object): void {
  users.delete(user);
  if (users.size === 0) void discardSpareShells();
}

/**
 * Have a PowerShell ready before the first command, for `user` until `releaseShells`: called as a turn starts, so
 * what its start costs is spent while the model thinks, and by the app as soon as a message is being written
 * (`POST /api/shell/ready`), so it is spent while the developer types. `QM_SHELL_WARMUP=0` leaves it out (the
 * tests, which start hundreds of sessions).
 */
export function warmShell(shell: Pick<ShellChoice, "name" | "program" | "sandbox">, user: object): void {
  users.add(user);
  if (process.env.QM_SHELL_WARMUP === "0") return;
  const { argv, stdin, sandbox = false } = shellInvocation(shell, "");
  if (stdin === undefined) return;
  const env = environment(sandbox);
  prepareSpares(argv, env, spareKey(argv, env, sandbox), sandbox);
  for (const waiting of spares) keepWaiting(waiting);
}

/** Git Bash, started here: it takes no source on its stdin, and its start is not one that is held up. */
function startDirect(argv: string[], cwd: string, env: Record<string, string | undefined>): ShellProcess {
  const child = Bun.spawn(argv, { cwd, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  return {
    pid: child.pid, startMs: 0, stdout: child.stdout, stderr: child.stderr, exited: child.exited,
    get exitCode() { return child.exitCode; },
    write: () => {}, kill: () => child.kill(), hold: (on) => (on ? child.ref() : child.unref()),
  };
}

/**
 * Start `invocation` in `cwd` with the environment as it is now, its source (if any) written to stdin
 * and stdin then closed. A PowerShell invocation uses the spare when it fits (waiting for one still
 * starting), and leaves others starting for the next commands. Rejects when the process cannot be
 * started. This thread is never blocked by a PowerShell's start (`shell-process.ts`).
 */
export async function startShell(invocation: ShellInvocation, cwd: string): Promise<ShellProcess> {
  const { argv, stdin, sandbox = false } = invocation;
  // The folder is opened first: a command that would find it closed is not started.
  if (sandbox) await openFor(cwd);
  const env = environment(sandbox);
  if (stdin === undefined) return startDirect(argv, cwd, env);
  return startPowerShell({ argv, stdin }, cwd, env, sandbox);
}

async function startPowerShell(invocation: { argv: string[]; stdin: string }, cwd: string, env: Record<string, string | undefined>, sandbox: boolean): Promise<ShellProcess> {
  const key = spareKey(invocation.argv, env, sandbox);
  let taken: ShellProcess | undefined;
  // A folder that is not there fails as a fresh start fails: it cannot be started there.
  const usable = invocation.stdin.startsWith(POWERSHELL_PREAMBLE + "\n") && statSync(cwd, { throwIfNoEntry: false })?.isDirectory();
  while (!taken && spares.length > 0) {
    const waiting = spares.shift()!;
    if (!usable || waiting.key !== key) {
      void stopSpare(waiting);
      continue;
    }
    clearTimeout(waiting.timer);
    // The oldest is the first to be ready.
    const ready = await waiting.process.catch(() => undefined);
    if (ready) waitingPids.delete(ready.pid);
    if (ready?.exitCode === null) {
      ready.hold(true);
      taken = ready;
    }
  }
  const started = taken ?? (await startProcess(invocation.argv, cwd, env, sandbox));
  // The spare has run the preamble already: only the move into the folder and the command follow it.
  started.write(taken ? moveInto(cwd) + invocation.stdin.slice(POWERSHELL_PREAMBLE.length + 1) : invocation.stdin, true);
  if (!taken) noteStart(started.startMs);
  prepareSpares(invocation.argv, env, key, sandbox);
  return started;
}
