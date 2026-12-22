/**
 * Starts one shell off the main thread (`shell-process.ts`) and passes its input and output along. Starting a
 * process can block its thread for as long as the system's security software takes to look at it: 10 s has been
 * measured for the Microsoft Store's PowerShell started by a downloaded `qm.exe`. Here only this thread waits,
 * and as each shell has a worker of its own, one held up delays no other's output.
 */
type Pipe = "stdout" | "stderr";
export type ToWorker =
  | { do: "start"; argv: string[]; cwd: string; env: Record<string, string | undefined> }
  | { do: "write"; text: string; end: boolean }
  | { do: "cancel"; pipe: Pipe };
export type FromWorker = { started: number } | { failed: string } | { pipe: Pipe; chunk?: Uint8Array } | { exited: number };

declare const self: Worker;
const tell = (message: FromWorker) => self.postMessage(message);
let child: Bun.Subprocess<"pipe", "pipe", "pipe"> | undefined;
const cancels: Partial<Record<Pipe, () => void>> = {};

async function pump(pipe: Pipe, stream: ReadableStream<Uint8Array>): Promise<void> {
  const reader = stream.getReader();
  cancels[pipe] = () => void reader.cancel().catch(() => {});
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      tell({ pipe, chunk: value });
    }
  } catch {
    // Cancelled, or the pipe broke as the process was stopped: what arrived was sent.
  }
  tell({ pipe });
}

self.onmessage = ({ data }: MessageEvent<ToWorker>) => {
  if (data.do === "start") {
    const { argv, cwd, env } = data;
    try {
      // Stands in for a start the system holds up (test/shell-start.test.ts).
      const delay = Number(env.QM_SHELL_START_DELAY_MS);
      if (delay > 0) Bun.sleepSync(delay);
      child = Bun.spawn(argv, { cwd, env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
      tell({ started: child.pid });
      void pump("stdout", child.stdout);
      void pump("stderr", child.stderr);
      void child.exited.then((code) => tell({ exited: code }));
    } catch (error) {
      tell({ failed: error instanceof Error ? error.message : String(error) });
    }
  } else if (data.do === "cancel") {
    cancels[data.pipe]?.();
  } else {
    try {
      child?.stdin.write(data.text);
      if (data.end) child?.stdin.end();
      else void child?.stdin.flush();
    } catch {
      // The process has gone: its exit says so.
    }
  }
};
