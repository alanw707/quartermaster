import { SANDBOXED, SHELL_HOST, type FromHost, type ToHost } from "./shell-host.ts";
import { COMPILED } from "./version.ts";

/** A running shell, as the tools use it. */
export type ShellProcess = {
  readonly pid: number;
  /** How long the system took to start it. */
  readonly startMs: number;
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
type Host = { child: Bun.Subprocess; entries: Map<number, Entry>; idle: Host[] };
/** Hosts with no shell of their own just now, kept for the next: they end when qm does. A sandboxed one stays so, and serves only such shells. */
const plain: Host[] = [];
const sandboxed: Host[] = [];
/** The idle hosts kept: more were needed only for a burst. */
const IDLE_HOSTS = 3;
let ids = 0;

/** A host for one shell. Each has its own, so a start the system holds up delays no other's start or output. */
function freeHost(sandbox: boolean): Host {
  const idle = sandbox ? sandboxed : plain;
  const kept = idle.pop();
  if (kept) return kept;
  const entries = new Map<number, Entry>();
  const argv = [process.execPath, ...(COMPILED ? [] : [`${import.meta.dir}/shell-host.ts`]), SHELL_HOST, ...(sandbox ? [SANDBOXED] : [])];
  const child = Bun.spawn(argv, {
    env: { ...process.env },
    stdin: "ignore", stdout: "ignore", stderr: "ignore",
    windowsHide: true,
    serialization: "advanced",
    ipc: (message: FromHost) => entries.get(message.id)?.hear(message),
  });
  const made: Host = { child, entries, idle };
  child.unref();
  void child.exited.then(() => {
    const at = idle.indexOf(made);
    if (at >= 0) idle.splice(at, 1);
    // Its shell can no longer be heard: it has failed.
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
    own = freeHost(sandbox);
  } catch (error) {
    return Promise.reject(error);
  }
  const { child, entries, idle } = own;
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
    if (!entries.delete(id)) return;
    settleHold();
    if (child.exitCode !== null || child.killed) return;
    if (idle.length < IDLE_HOSTS) idle.push(own);
    else child.kill();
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
        return start.resolve({
          pid, startMs: data.ms, stdout, stderr, exited: exit.promise,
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
  settleHold();
  send({ do: "start", id, argv, cwd, env });
  return start.promise;
}
