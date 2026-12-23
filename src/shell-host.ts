/**
 * The shell host: a process of qm's own that starts PowerShells for it (`shell-process.ts`) and passes their
 * input and output along. Starting a process can block its caller for as long as the system's security
 * software takes to look at it: 10 s has been measured for the Microsoft Store's PowerShell started by a
 * downloaded `qm.exe`. Here only this process waits.
 *
 * A process, not a thread: on Windows, processes started at the same moment by two threads of one process
 * inherit each other's pipes, so a finished command's output never ends while the other runs. This one starts
 * its shells one after another, so none inherits another's, and shares no handles with qm.
 */
import { dlopen, FFIType, ptr } from "bun:ffi";

type Pipe = "stdout" | "stderr";
export type ToHost =
  | { do: "start"; id: number; argv: string[]; cwd: string; env: Record<string, string | undefined> }
  | { do: "write"; id: number; text: string; end: boolean }
  | { do: "cancel"; id: number; pipe: Pipe };
export type FromHost =
  | { id: number; started: number }
  | { id: number; failed: string }
  | { id: number; pipe: Pipe; chunk?: Uint8Array }
  | { id: number; exited: number };

/** The argument that makes `qm` this process. */
export const SHELL_HOST = "__shell-host";
/** Its argument for a host whose shells are sandboxed (ADR-0035). */
export const SANDBOXED = "sandboxed";

/**
 * Put this process at Windows' low integrity level, for good: every process it starts from then on is at it too,
 * and can write only where a folder is labelled low (sandbox.ts). Throws when Windows refuses.
 */
function lowerIntegrity(): void {
  const { symbols: kernel } = dlopen("kernel32.dll", { GetCurrentProcess: { args: [], returns: FFIType.ptr }, GetLastError: { args: [], returns: FFIType.u32 } });
  const { symbols: advapi } = dlopen("advapi32.dll", {
    OpenProcessToken: { args: [FFIType.ptr, FFIType.u32, FFIType.ptr], returns: FFIType.i32 },
    SetTokenInformation: { args: [FFIType.u64, FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
  });
  const [TOKEN_QUERY, TOKEN_ADJUST_DEFAULT, TokenIntegrityLevel, SE_GROUP_INTEGRITY] = [0x8, 0x80, 25, 0x20n];
  const token = new BigUint64Array(1);
  if (!advapi.OpenProcessToken(kernel.GetCurrentProcess(), TOKEN_QUERY | TOKEN_ADJUST_DEFAULT, ptr(token))) throw new Error(`Windows error ${kernel.GetLastError()}`);
  // S-1-16-4096, the low mandatory level.
  const low = new Uint8Array([1, 1, 0, 0, 0, 0, 0, 16, 0, 0x10, 0, 0]);
  const label = new BigUint64Array([BigInt(ptr(low)), SE_GROUP_INTEGRITY]);
  if (!advapi.SetTokenInformation(token[0]!, TokenIntegrityLevel, ptr(label), label.byteLength + low.byteLength)) throw new Error(`Windows error ${kernel.GetLastError()}`);
}

type Running = { child: Bun.Subprocess<"pipe", "pipe", "pipe">; cancels: Partial<Record<Pipe, () => void>> };

export function runShellHost(sandboxed: boolean): void {
  // Unable to be sandboxed, it starts nothing: a command never runs with more rights than it was to have.
  let refused: string | undefined;
  if (sandboxed) {
    try { lowerIntegrity(); } catch (error) { refused = `the sandbox could not be set up (${error instanceof Error ? error.message : String(error)})`; }
  }
  const running = new Map<number, Running>();
  let started = false;
  const tell = (message: FromHost) => void process.send?.(message);

  async function pump(id: number, pipe: Pipe, own: Running): Promise<void> {
    const reader = own.child[pipe].getReader();
    own.cancels[pipe] = () => void reader.cancel().catch(() => {});
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        tell({ id, pipe, chunk: value });
      }
    } catch {
      // Cancelled, or the pipe broke as the process was stopped: what arrived was sent.
    }
    tell({ id, pipe });
  }

  process.on("message", (message) => {
    const data = message as ToHost;
    if (data.do === "start") {
      const { id, argv, cwd, env } = data;
      if (refused) return tell({ id, failed: refused });
      try {
        // Stands in for the first start, which the system holds up (test/shell-start.test.ts).
        const delay = Number(env.QM_SHELL_START_DELAY_MS);
        if (delay > 0 && !started) Bun.sleepSync(delay);
        started = true;
        const child = Bun.spawn(argv, { cwd, env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
        const own: Running = { child, cancels: {} };
        running.set(id, own);
        tell({ id, started: child.pid });
        const pipes = Promise.all([pump(id, "stdout", own), pump(id, "stderr", own)]);
        void child.exited.then((code) => tell({ id, exited: code }));
        void Promise.all([pipes, child.exited]).then(() => running.delete(id));
      } catch (error) {
        tell({ id, failed: error instanceof Error ? error.message : String(error) });
      }
      return;
    }
    const own = running.get(data.id);
    if (!own) return;
    if (data.do === "cancel") return own.cancels[data.pipe]?.();
    try {
      // Each can also fail later, as a promise. Unheard, that would end this process and every other shell in it.
      const gone = () => {};
      Promise.resolve(own.child.stdin.write(data.text)).catch(gone);
      Promise.resolve(data.end ? own.child.stdin.end() : own.child.stdin.flush()).catch(gone);
    } catch {
      // The process has gone: its exit says so.
    }
  });
  // Ctrl+C reaches every process of the console: qm decides what it ends.
  process.on("SIGINT", () => {});
  // qm has gone, however it went: a waiting shell reads the end of its stdin and exits.
  process.on("disconnect", () => process.exit(0));
}

if (import.meta.main && process.argv[2] === SHELL_HOST) runShellHost(process.argv[3] === SANDBOXED);
