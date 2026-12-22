/**
 * The shell host: a process of qm's own that starts PowerShells for it (`shell-process.ts`) and passes their
 * input and output along. Starting a process can block its caller for as long as the system's security
 * software takes to look at it: 10 s has been measured for the Microsoft Store's PowerShell started by a
 * downloaded `qm.exe`. Here only this process waits.
 *
 * A process, not a thread: on Windows, processes started at the same moment by two threads of one process
 * inherit each other's pipes, so a finished command's output never ends while the other runs. This one runs a
 * single shell at a time, and shares no handles with qm or with another host.
 */
type Pipe = "stdout" | "stderr";
export type ToHost =
  | { do: "start"; id: number; argv: string[]; cwd: string; env: Record<string, string | undefined> }
  | { do: "write"; id: number; text: string; end: boolean }
  | { do: "cancel"; id: number; pipe: Pipe };
export type FromHost =
  | { id: number; started: number; ms: number }
  | { id: number; failed: string }
  | { id: number; pipe: Pipe; chunk?: Uint8Array }
  | { id: number; exited: number };

/** The argument that makes `qm` this process. */
export const SHELL_HOST = "__shell-host";

type Running = { child: Bun.Subprocess<"pipe", "pipe", "pipe">; cancels: Partial<Record<Pipe, () => void>> };

export function runShellHost(): void {
  const running = new Map<number, Running>();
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
      const asked = performance.now();
      try {
        // Stands in for a start the system holds up (test/shell-start.test.ts).
        const delay = Number(env.QM_SHELL_START_DELAY_MS);
        if (delay > 0) Bun.sleepSync(delay);
        const child = Bun.spawn(argv, { cwd, env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
        const own: Running = { child, cancels: {} };
        running.set(id, own);
        tell({ id, started: child.pid, ms: performance.now() - asked });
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
      own.child.stdin.write(data.text);
      if (data.end) own.child.stdin.end();
      else void own.child.stdin.flush();
    } catch {
      // The process has gone: its exit says so.
    }
  });
  // Ctrl+C reaches every process of the console: qm decides what it ends.
  process.on("SIGINT", () => {});
  // qm has gone, however it went: a waiting shell reads the end of its stdin and exits.
  process.on("disconnect", () => process.exit(0));
}

if (import.meta.main && process.argv[2] === SHELL_HOST) runShellHost();
