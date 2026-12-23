import { SANDBOXED, SHELL_HOST, type FromHost, type ToHost } from "./shell-host.ts";
import { COMPILED } from "./version.ts";

/** A running shell, as the tools use it. */
export type ShellProcess = {
  readonly pid: number;
  readonly stdout: ReadableStream<Uint8Array>;
  readonly stderr: ReadableStream<Uint8Array>;
  readonly exited: Promise<number>;
  /** Null until it has exited. */
  readonly exitCode: number | null;
  write(text: string, end: boolean): void;
  /** Stop the process itself, at once and from here. */
  kill(): void;
  /** Whether qm stays running for it: on at the start. */
  hold(on: boolean): void;
};

type Entry = { held: boolean; hear(message: FromHost): void; fail(error: Error): void };
type Host = {
  child: Bun.Subprocess;
  entries: Map<number, Entry>;
  /** The hosts of its kind that run, the one to use first. */
  pool: Host[];
  /** Whether a shell has started in it: Windows holds up only a process's first (see `hostFor`). */
  proven: boolean;
  /** When each start it has not answered yet was asked for. */
  asked: Map<number, number>;
};
/** The hosts running, which end when qm does. A sandboxed one stays so, and serves only such shells. */
const plain: Host[] = [];
const sandboxed: Host[] = [];
/** A start this late in a host that has started shells before is stuck: others go to another host. */
const STUCK_MS = 500;
let ids = 0;

/**
 * The host to start a shell in: one for all of them. Windows holds up the first start of the Microsoft Store's
 * PowerShell in each process, for 2 to 5 s, and no later one there (about 30 ms each), so a host of its own for
 * each shell would pay that every time. While the first is held up the rest wait behind it, no later than they
 * would in a host of their own. Should a later start be stuck after all, the next goes to another host.
 */
function hostFor(sandbox: boolean): Host {
  const pool = sandbox ? sandboxed : plain;
  const now = performance.now();
  const usable = pool.find((host) => !host.proven || [...host.asked.values()].every((asked) => now - asked < STUCK_MS));
  if (usable) return usable;
  const entries = new Map<number, Entry>();
  const argv = [process.execPath, ...(COMPILED ? [] : [`${import.meta.dir}/shell-host.ts`]), SHELL_HOST, ...(sandbox ? [SANDBOXED] : [])];
  const child = Bun.spawn(argv, {
    env: { ...process.env },
    stdin: "ignore", stdout: "ignore", stderr: "ignore",
    windowsHide: true,
    serialization: "advanced",
    ipc: (message: FromHost) => entries.get(message.id)?.hear(message),
  });
  const made: Host = { child, entries, pool, proven: false, asked: new Map() };
  pool.push(made);
  child.unref();
  void child.exited.then(() => {
    const at = pool.indexOf(made);
    if (at >= 0) pool.splice(at, 1);
    // Its shells can no longer be heard: they have failed.
    for (const entry of [...entries.values()]) entry.fail(new Error("the shell host ended"));
  });
  return made;
}

/** Start `argv` in `cwd` without blocking qm, in the sandbox or not. Rejects when it cannot be started so. */
export function startProcess(argv: string[], cwd: string, env: Record<string, string | undefined>, sandbox = false): Promise<ShellProcess> {
  const start = Promise.withResolvers<ShellProcess>();
  const exit = Promise.withResolvers<number>();
  // Heard by whoever holds the process; a start that failed has told its caller already.
  exit.promise.catch(() => {});
  let own: Host;
  try {
    own = hostFor(sandbox);
  } catch (error) {
    return Promise.reject(error);
  }
  const { child, entries, pool, asked } = own;
  const id = ++ids;
  const send = (message: ToHost) => {
    try { child.send(message); } catch { /* the host has gone: its end fails every entry */ }
  };
  /** qm stays running while a shell someone waits for runs. */
  const settleHold = () => ([...entries.values()].some((entry) => entry.held) ? child.ref() : child.unref());
  let exitCode: number | null = null;
  const feeds: { [pipe: string]: ReadableStreamDefaultController<Uint8Array> | undefined } = {};
  const open = new Set(["stdout", "stderr"]);
  const pipe = (name: "stdout" | "stderr") => new ReadableStream<Uint8Array>({
    start: (controller) => void (feeds[name] = controller),
    cancel: () => {
      feeds[name] = undefined;
      send({ do: "cancel", id, pipe: name });
    },
  });
  const [stdout, stderr] = [pipe("stdout"), pipe("stderr")];
  const close = (name: string) => {
    feeds[name]?.close();
    feeds[name] = undefined;
    open.delete(name);
  };
  const over = () => {
    asked.delete(id);
    if (!entries.delete(id)) return;
    settleHold();
    // The first is kept for the next shell; one added when it was stuck goes with its last.
    if (entries.size === 0 && pool[0] !== own && child.exitCode === null && !child.killed) child.kill();
  };
  const entry: Entry = {
    held: true,
    fail: (error) => {
      over();
      for (const name of [...open]) close(name);
      start.reject(error);
      exit.reject(error);
    },
    hear: (data) => {
      if ("failed" in data) return entry.fail(new Error(data.failed));
      if ("started" in data) {
        const pid = data.started;
        asked.delete(id);
        // Those that waited behind the first are only now being started.
        if (!own.proven) for (const waiting of asked.keys()) asked.set(waiting, performance.now());
        own.proven = true;
        return start.resolve({
          pid, stdout, stderr, exited: exit.promise,
          get exitCode() { return exitCode; },
          write: (text, end) => send({ do: "write", id, text, end }),
          kill: () => {
            if (exitCode !== null) return;
            try { process.kill(pid, "SIGKILL"); } catch { /* gone already */ }
          },
          hold: (on) => { entry.held = on; settleHold(); },
        });
      }
      if ("exited" in data) exit.resolve(exitCode = data.exited);
      else if (data.chunk) feeds[data.pipe]?.enqueue(data.chunk);
      else close(data.pipe);
      if (exitCode !== null && open.size === 0) over();
    },
  };
  entries.set(id, entry);
  asked.set(id, performance.now());
  settleHold();
  send({ do: "start", id, argv, cwd, env });
  return start.promise;
}
