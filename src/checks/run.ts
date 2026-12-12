import { killProcessTree, type ShellChoice } from "../tools/shell.ts";
import type { OutputStore } from "../context/output-store.ts";
import type { CheckConfig } from "./config.ts";

/**
 * Running one check (milestone nine, ticket 01; ADR-0022). The command runs in
 * the session's shell, in its folder, as the shell tool runs a command: the same
 * shell program and preamble, stdin closed, the process tree killed on a
 * timeout or an interrupt (`killProcessTree`, exported by tools/shell.ts). The
 * shell tool's own command line and output collection are not exported, so
 * they are written again here, keeping both pipes in the order output arrived.
 *
 * The permission check is the caller's (the runner decides it as a shell call);
 * this only runs what was allowed.
 */

// As tools/shell.ts: no progress bars as CLIXML on stderr, and output in UTF-8.
const PREAMBLE = "$ProgressPreference = 'SilentlyContinue'; [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); ";

/** The command line that runs one command in the chosen shell, as the shell tool's. */
export function checkCommandLine(shell: Pick<ShellChoice, "name" | "program">, command: string): string[] {
  if (shell.name === "bash") return [shell.program, "-c", command];
  return [shell.program, "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", PREAMBLE + command];
}

/** How long the output may keep arriving after the shell has exited, from something it started. */
const SETTLE_MS = 2_000;
/** The tail a `check_run` carries: at most this many lines, and characters. */
const TAIL_LINES = 20;
const TAIL_CHARS = 2_000;

/** What a check did: its exit code, or that it timed out, was stopped, or could not be found. */
export type CheckResult = {
  visual?: import("../browser/visual.ts").VisualEvidence;
  exitCode?: number;
  timedOut?: true;
  interrupted?: true;
  missing?: true;
  durationMs: number;
  /** Its whole output, both pipes as they arrived. */
  output: string;
  /** Where the output is kept: its SHA-256 in the store. */
  outputRef: string;
  tail: string;
};

/** The last lines of an output, for a glance. */
export function tailOf(output: string): string {
  const lines = output.replace(/\s+$/, "").split(/\r?\n/);
  const tail = lines.slice(-TAIL_LINES).join("\n");
  return tail.length > TAIL_CHARS ? `…${tail.slice(-TAIL_CHARS)}` : tail;
}

/**
 * Whether the shell said the command's first word is not a command: PowerShell's
 * "The term 'x' is not recognized", or exit code 127 in bash. Pure.
 */
export function commandNotFound(shell: Pick<ShellChoice, "name">, command: string, exitCode: number, output: string): boolean {
  if (exitCode === 0) return false;
  if (shell.name === "bash") return exitCode === 127;
  const first = command.trim().split(/\s+/)[0]?.replace(/^&\s*/, "").replace(/^['"]|['"]$/g, "") ?? "";
  const term = /The term '([^']+)' is not recognized/.exec(output)?.[1];
  return term !== undefined && term.toLowerCase() === first.toLowerCase();
}

export type RunCheckOptions = {
  shell: Pick<ShellChoice, "name" | "program">;
  /** Where the whole output is kept (the session's Output Store). */
  store: OutputStore;
  /** Stops the check and everything it started. */
  signal?: AbortSignal;
  /** Hears the output as it arrives. */
  onOutput?: (piece: string) => void;
  /** In place of the check's own timeout, for tests. */
  timeoutMs?: number;
};

/** Run one check in `cwd`. Never throws for the command's own failure: that is its result. */
export async function runCheck(check: Pick<CheckConfig, "command" | "timeoutSeconds">, cwd: string, options: RunCheckOptions): Promise<CheckResult> {
  const started = Date.now();
  const finish = (fields: Omit<CheckResult, "durationMs" | "outputRef" | "tail" | "output">, output: string): CheckResult => ({
    ...fields,
    durationMs: Date.now() - started,
    output,
    outputRef: options.store.put(output).sha256,
    tail: tailOf(output),
  });
  if (options.signal?.aborted) return finish({ interrupted: true }, "");
  let child;
  try {
    child = Bun.spawn(checkCommandLine(options.shell, check.command), { cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  } catch (error) {
    // The shell itself could not be started.
    return finish({ missing: true }, `Could not start ${options.shell.program}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const pid = child.pid;
  let output = "";
  const readers = [child.stdout.getReader(), child.stderr.getReader()];
  const pipes = readers.map(async (reader) => {
    const decoder = new TextDecoder();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const piece = decoder.decode(value, { stream: true });
        output += piece;
        options.onOutput?.(piece);
      }
    } catch {
      // The pipe broke as the processes were stopped: what arrived is kept.
    }
  });
  let timedOut = false;
  let interrupted = false;
  const onAbort = () => {
    interrupted = true;
    killProcessTree(pid);
  };
  options.signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    killProcessTree(pid);
  }, options.timeoutMs ?? check.timeoutSeconds * 1000);
  try {
    const exitCode = await child.exited;
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
    // Something the command started may still hold the pipes: wait a little, then stop reading.
    const all = Promise.all(pipes);
    const settled = await Promise.race([all.then(() => true), Bun.sleep(SETTLE_MS).then(() => false)]);
    if (!settled) for (const reader of readers) void reader.cancel().catch(() => {});
    if (interrupted) return finish({ interrupted: true }, output);
    if (timedOut) return finish({ timedOut: true }, output);
    if (commandNotFound(options.shell, check.command, exitCode, output)) return finish({ missing: true, exitCode }, output);
    return finish({ exitCode }, output);
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
  }
}
