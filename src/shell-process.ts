import type { FromWorker, ToWorker } from "./shell-worker.ts";

/** A running shell, as the tools use it. */
export type ShellProcess = {
  readonly pid: number;
  readonly stdout: ReadableStream<Uint8Array>;
  readonly stderr: ReadableStream<Uint8Array>;
  readonly exited: Promise<number>;
  /** Null until it has exited. */
  readonly exitCode: number | null;
  write(text: string, end: boolean): void;
  /** Stop the process itself, at once and from this thread. */
  kill(): void;
  /** Whether qm stays running for it: on at the start. */
  hold(on: boolean): void;
};

/** Start `argv` in `cwd`, in a worker of its own, so this thread is never blocked by it. Rejects when it cannot be started. */
export function startProcess(argv: string[], cwd: string, env: Record<string, string | undefined>): Promise<ShellProcess> {
  const worker = new Worker(new URL("./shell-worker.ts", import.meta.url).href, { smol: true } as WorkerOptions) as Worker & Pick<Bun.Worker, "ref" | "unref">;
  const send = (message: ToWorker) => worker.postMessage(message);
  const start = Promise.withResolvers<ShellProcess>();
  const exit = Promise.withResolvers<number>();
  // Heard by whoever holds the process; a start that failed has told its caller already.
  exit.promise.catch(() => {});
  let exitCode: number | null = null;
  const feeds: { [pipe: string]: ReadableStreamDefaultController<Uint8Array> | undefined } = {};
  const open = new Set(["stdout", "stderr"]);
  const pipe = (name: "stdout" | "stderr") => new ReadableStream<Uint8Array>({
    start: (controller) => void (feeds[name] = controller),
    cancel: () => {
      feeds[name] = undefined;
      send({ do: "cancel", pipe: name });
    },
  });
  const [stdout, stderr] = [pipe("stdout"), pipe("stderr")];
  const close = (name: string) => {
    feeds[name]?.close();
    feeds[name] = undefined;
    open.delete(name);
  };
  const fail = (error: Error) => {
    worker.terminate();
    for (const name of [...open]) close(name);
    start.reject(error);
    exit.reject(error);
  };
  worker.onerror = (event) => fail(new Error(`the shell's worker failed: ${event.message}`));
  worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
    if ("failed" in data) return fail(new Error(data.failed));
    if ("started" in data) {
      const pid = data.started;
      return start.resolve({
        pid, stdout, stderr, exited: exit.promise,
        get exitCode() { return exitCode; },
        write: (text, end) => send({ do: "write", text, end }),
        kill: () => {
          if (exitCode !== null) return;
          try { process.kill(pid, "SIGKILL"); } catch { /* gone already */ }
        },
        hold: (on) => (on ? worker.ref() : worker.unref()),
      });
    }
    if ("exited" in data) exit.resolve(exitCode = data.exited);
    else if (data.chunk) feeds[data.pipe]?.enqueue(data.chunk);
    else close(data.pipe);
    // All it had to say has been said.
    if (exitCode !== null && open.size === 0) worker.terminate();
  };
  send({ do: "start", argv, cwd, env });
  return start.promise;
}
