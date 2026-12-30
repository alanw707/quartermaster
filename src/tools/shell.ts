import { ActionsRetries } from "./actions-retries.ts";
import { Type, type Static } from "@mariozechner/pi-ai";
import type { ShellName } from "../settings.ts";
import type { ToolContext, UndescribedTool } from "./context.ts";
import { findGitBash } from "./git-bash.ts";
import { MAX_JOBS, type Jobs } from "./job.ts";
import { looksRefused, sandboxNote } from "../sandbox.ts";
import { shellInvocation, startShell } from "../shell-invocation.ts";
import type { ShellChoice } from "./shell-types.ts";
import { DEFAULT_SHELL_TIMEOUT, MAX_SHELL_TIMEOUT } from "./shell-limits.ts";

export { DEFAULT_SHELL_TIMEOUT, MAX_SHELL_TIMEOUT };
export type { ShellChoice } from "./shell-types.ts";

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

/**
 * Kill a process and everything it started; true when that was done. On Windows, killing the shell alone leaves
 * its children running, so `taskkill /T` is run, and waited for without blocking: it takes a few hundred ms even
 * for a process already gone. Never rejects.
 */
export async function killProcessTree(pid: number): Promise<boolean> {
  if (process.platform === "win32") {
    // PowerShell startup can spend several seconds under endpoint scanning; a 2 s
    // taskkill window produced false “stop failed” reports while the process tree
    // was still terminating. Keep it bounded, but allow Windows to finish the tree kill.
    try {
      const taskkill = Bun.spawn(["taskkill", "/PID", String(pid), "/T", "/F"], { timeout: 8000, stdin: "ignore", stdout: "ignore", stderr: "ignore" });
      return (await taskkill.exited) === 0;
    } catch {
      return false;
    }
  }
  try {
    return process.kill(pid, "SIGKILL");
  } catch {
    return false;
  }
}

/** `killProcessTree`, done before it returns (blocking, up to 8 s on Windows): for a process about to exit, which would cut off a kill still under way. */
export function killProcessTreeSync(pid: number): boolean {
  if (process.platform === "win32") {
    return Bun.spawnSync(["taskkill", "/PID", String(pid), "/T", "/F"], { timeout: 8000, stdin: "ignore", stdout: "ignore", stderr: "ignore" }).success;
  }
  try {
    return process.kill(pid, "SIGKILL");
  } catch {
    return false;
  }
}

/**
 * How long the output may stay silent, once the shell has exited, before the
 * tool stops waiting for it. A process the command left running (a server, a
 * watcher) inherits the output pipes and keeps them open after the shell is gone.
 */
const SETTLE_MS = 300;
/** Characters of a running command's latest output given to whoever watches it, and how often at most. */
const PROGRESS_CHARS = 4000;
const PROGRESS_EVERY_MS = 250;
/** The longest the tool waits for that quiet once the shell has exited, when a process left running keeps printing. */
const MAX_SETTLE_MS = 3000;

function parametersFor(shell: ShellChoice) {
  return Type.Object({
    command: Type.String({ description: shell.name === "bash" ? "The bash command to run." : "The PowerShell command to run." }),
    // For the developer, not read here (ADR-0034): the app shows it in place of the command, which is a click away.
    // Required of the model, which otherwise often leaves it out; a call without one still runs (`prepareArguments`).
    summary: Type.String({ description: "What this is for, for the developer, in 3 to 8 plain words, such as \"Run the tests\"." }),
    timeout: Type.Optional(
      Type.Number({
        description: `Seconds the command may run before it is stopped. Default ${DEFAULT_SHELL_TIMEOUT}, at most ${MAX_SHELL_TIMEOUT}. Give more for a long build or test run.`,
      }),
    ),
    // Read by the preview rule `slice` (src/context/preview.ts), not here: the command runs and reports in full either way.
    head: Type.Optional(Type.Integer({ minimum: 1, description: "Return only the first N lines of output." })),
    tail: Type.Optional(Type.Integer({ minimum: 1, description: "Return only the last N lines, e.g. a test run's result. The rest is kept in a file." })),
  });
}

/** What the tool waits on, replaceable in tests so none of them sleeps for minutes. */
export type ShellTiming = { defaultTimeoutMs?: number; settleMs?: number; maxSettleMs?: number; stopGraceMs?: number;
  spawn?: () => { pid: number; stdout: ReadableStream<Uint8Array>; stderr: ReadableStream<Uint8Array>; exited: Promise<number> };
  stop?: (pid: number) => boolean | void | Promise<boolean | void>;
};

class Interrupted extends Error {}

/** What `work` gives, or undefined as soon as `signal` aborts. */
async function untilAborted<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T | undefined> {
  if (!signal) return work;
  const aborted = Promise.withResolvers<undefined>();
  const stop = () => aborted.resolve(undefined);
  signal.addEventListener("abort", stop, { once: true });
  if (signal.aborted) stop();
  try {
    return await Promise.race([work, aborted.promise]);
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

/** One output pipe, read as it arrives, so the text so far is there whenever the tool stops waiting. */
function collect(stream: ReadableStream<Uint8Array>, onChunk: (piece: string) => void) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let retaining = true;
  const done = (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const piece = decoder.decode(value, { stream: true });
        onChunk(piece);
        if (retaining) text += piece;
      }
    } catch {
      // Cancelled, or the pipe broke when the processes were stopped: what arrived is kept.
    }
  })();
  return {
    done,
    text: () => text,
    /** A background job owns future output; release the shell collector's duplicate history. */
    detach: () => { retaining = false; },
    stop: () => void reader.cancel().catch(() => {}),
  };
}

/** The exit code first, so the output cap, which keeps the start, never cuts it off. */
function report(exit: string, stdout: string, stderr: string): string {
  let text = `${exit}\n`;
  if (stdout) text += `\n${stdout}`;
  if (stderr) text += `\n[stderr]\n${stderr}`;
  if (!stdout && !stderr) text += "\n(no output)";
  return text;
}

/**
 * `jobs`, when the session has the `job` tool: a command still running at
 * its timeout is handed to it and runs on (ticket 05). Without it, as in a
 * session recorded before there were jobs, the command is stopped.
 */
export function shellTool(context: ToolContext, shell: ShellChoice, timing: ShellTiming = {}, jobs?: Jobs): UndescribedTool<ReturnType<typeof parametersFor>> {
  const retries = new ActionsRetries();
  const settleMs = timing.settleMs ?? SETTLE_MS;
  const maxSettleMs = timing.maxSettleMs ?? MAX_SETTLE_MS;
  return {
    name: "shell",
    label: "Shell",
    parameters: parametersFor(shell),
    // Never a reason not to run: a call that leaves its summary out is shown by its command (command-words.ts).
    prepareArguments: (args) => (typeof args === "object" && args !== null && typeof (args as { summary?: unknown }).summary !== "string" ? { ...args, summary: "" } : args) as Static<ReturnType<typeof parametersFor>>,
    async execute(_id, { command, summary, timeout }, signal, onUpdate) {
      if (signal?.aborted) throw new Error("The command was interrupted before it started.");
      retries.check(command);
      const invocation = shellInvocation(shell, command);
      let child;
      try {
        if (timing.spawn) {
          child = timing.spawn();
        } else {
          // Never the session's own stdin: scripted PowerShell only receives the generated command source and then EOF,
          // written to a spare PowerShell already started when there is one.
          const starting = startShell(invocation, context.cwd);
          // A start can take seconds; an interrupt does not wait for it, and what starts later is stopped.
          const started = await untilAborted(starting, signal);
          if (!started) {
            void starting.then(({ pid }) => killProcessTree(pid), () => {});
            throw new Interrupted("The command was interrupted before it started.");
          }
          child = started;
        }
      } catch (error) {
        if (error instanceof Interrupted) throw error;
        throw new Error(`Could not start ${shell.program}: ${error instanceof Error ? error.message : String(error)}`);
      }
      const goalId = jobs?.watchForeground(child.exited);
      const pid = child.pid;
      const startedAt = Date.now();
      const stop = async () => {
        if ((await (timing.stop ?? killProcessTree)(pid)) === false) throw new Error("Stop request failed.");
      };
      let onAbort!: () => void;
      const aborted = new Promise<"abort">(resolve => { onAbort = () => resolve("abort"); });
      signal?.addEventListener("abort", onAbort, { once: true });
      const seconds = typeof timeout === "number" && timeout > 0 ? Math.min(timeout, MAX_SHELL_TIMEOUT) : undefined;
      const timeoutMs = seconds !== undefined ? seconds * 1000 : (timing.defaultTimeoutMs ?? DEFAULT_SHELL_TIMEOUT * 1000);
      let timedOut = false;
      let noRoom = false;
      let passed: () => void = () => {};
      const timeoutPassed = new Promise<"timeout">((resolve) => (passed = () => resolve("timeout")));
      const timer = setTimeout(passed, timeoutMs);
      const waited = timeoutMs % 1000 === 0 ? `${timeoutMs / 1000} seconds` : `${timeoutMs} ms`;
      /** Set once the command runs on as a job: its output from then on is the job's. */
      let job: { id: number; heard(piece: string): void } | undefined;
      let lastChunk = Date.now();
      // What the command has printed lately, both pipes in the order it arrived, for whoever watches it run.
      let tail = "";
      let telling: ReturnType<typeof setTimeout> | undefined;
      const tell = () => {
        telling = undefined;
        onUpdate?.({ content: [{ type: "text", text: tail }], details: { exitCode: undefined as unknown as number } });
      };
      const heard = (piece: string) => {
        if (job) return job.heard(piece);
        lastChunk = Date.now();
        if (!onUpdate) return;
        tail = (tail + piece).slice(-PROGRESS_CHARS);
        telling ??= setTimeout(tell, PROGRESS_EVERY_MS);
      };
      const stdout = collect(child.stdout, heard);
      const stderr = collect(child.stderr, heard);
      const point = jobs?.canAdopt() ? jobs.yieldPoint(jobs.backgroundAfterMs) : undefined;
      try {
        const exit = child.exited.catch((error: unknown) => ({ error }));
        const waiting = [exit, timeoutPassed, aborted];
        let reason = await Promise.race(point ? [...waiting, point.ready] : waiting);
        if ((reason === "timeout" || reason === "yield") && !signal?.aborted) {
          job = jobs?.adopt({ command, summary, startedAt, initialOutput: tail, lastOutputAt: tail ? lastChunk : undefined, exited: child.exited, onExit: code => retries.finished(command, code), kill: stop,
            ...(timing.stop ? {} : { killSync: () => { if (!killProcessTreeSync(pid)) throw new Error("Stop request failed."); } }) });
          if (job) {
            // The job manager now owns future output and applies its own 1 MiB bound.
            // Keep only the pre-timeout report in this call, not a second growing copy.
            stdout.detach();
            stderr.detach();
            // Descendants can inherit the output pipes. Bound the drain after shell exit.
            const close = () => { stdout.stop(); stderr.stop(); };
            void child.exited.then(() => {
              const drain = setTimeout(close, maxSettleMs);
              void Promise.all([stdout.done, stderr.done]).then(() => clearTimeout(drain));
            }, close);
            // It outlives this call, and an interrupt of the turn: only `job` with `stop`, or the session's end, stops it.
            signal?.removeEventListener("abort", onAbort);
            const text = report(
              (reason === "yield" ? `The command continues in the background as job ${job.id}. Do not restart it. ` :
                `The command is still running after ${waited}, its timeout, and runs on as job ${job.id}. `) +
                `Call job with id ${job.id} to wait for it, read its new output, or stop it. This is its output so far.`,
              stdout.text(),
              stderr.text(),
            );
            return { content: [{ type: "text", text }], details: { job: job.id } as unknown as { exitCode: number } };
          }
          // If another call filled the last slot, retain the original timeout.
          if (reason === "yield") reason = await Promise.race(waiting);
        }
        if (typeof reason === "string") {
          timedOut = reason === "timeout" && !signal?.aborted;
          noRoom = jobs !== undefined;
          await stop().catch(() => { /* Only an observed exit confirms the shell ended. */ });
          reason = await Promise.race([exit, Bun.sleep(timing.stopGraceMs ?? 3000).then(() => "abort" as const)]);
        }
        if (typeof reason !== "number") {
          stdout.stop();
          stderr.stop();
          const why = typeof reason === "object" ? "Could not observe shell exit: " + String(reason.error)
            : timedOut ? "Command timed out" : "Command interrupted";
          throw new Error(report(why + "; exit not confirmed. The command may still be running. Do not restart it.", stdout.text(), stderr.text()));
        }
        const exitCode = reason;
        // The shell is gone. Its output normally ends with it; when something it
        // started still holds the pipes, wait only until they have gone quiet.
        let closed = false;
        const pipes = Promise.all([stdout.done, stderr.done]).then(() => void (closed = true));
        // The shell has ended: the timeout and the interrupt have nothing left to stop, and its id may
        // soon be another process's. An interrupt from here on only ends the wait below.
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        const interrupted = Boolean(signal?.aborted);
        const exited = Date.now();
        lastChunk = exited;
        // Quiet for `settleMs`, or `maxSettleMs` in all: a process that never stops printing cannot hold the turn.
        const settled = () => closed || Boolean(signal?.aborted) || Date.now() - lastChunk >= settleMs || Date.now() - exited >= maxSettleMs;
        while (!settled()) await Promise.race([pipes, Bun.sleep(Math.min(settleMs, 50))]);
        if (!closed) {
          stdout.stop();
          stderr.stop();
        }
        if (interrupted) throw new Error(report("The command was interrupted. Shell exited; descendant status unknown.", stdout.text(), stderr.text()));
        if (timedOut) {
          throw new Error(
            report(
              `The command was still running after ${waited}, its timeout. Shell exited; descendant status unknown. ` +
                (noRoom ? `It could not run on as a job: ${MAX_JOBS} jobs are already running. Stop one, or wait for one to end. ` : "") +
                "If it needs longer, call again with a larger timeout. If it never ends by itself (a watcher, a server, a prompt for input), run it another way.",
              stdout.text(),
              stderr.text(),
            ),
          );
        }
        let text = report(`Exit code: ${exitCode}`, stdout.text(), stderr.text());
        if (exitCode === 0) jobs?.succeeded(command, startedAt, goalId);
        const advice = retries.finished(command, exitCode);
        if (advice) text = advice + "\n" + text;
        if (shell.sandbox && exitCode !== 0 && looksRefused(stdout.text() + stderr.text())) text += `\n\n${sandboxNote(context.cwd)}`;
        if (!closed) text += "\n\n[A process this command started is still running and holds the output open. The shell itself has exited; later output is not shown.]";
        return { content: [{ type: "text", text }], details: { exitCode } };
      } finally {
        clearTimeout(timer);
        point?.close();
        clearTimeout(telling);
        signal?.removeEventListener("abort", onAbort);
      }
    },
  };
}
