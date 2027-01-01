/**
 * How qm reaches the process that starts its shells (docs/adr/0038): the desktop app's own small program in its
 * helper mode (`app/src-tauri/src/shell_helper.rs`) where that is beside `qm.exe`, over a named pipe, or else
 * `shell-host.ts` in a second qm. Both answer to the same messages, so `shell-process.ts` need not know which.
 */
import { existsSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { dirname, join } from "node:path";
import { SANDBOXED, SHELL_HOST, type FromHost, type ToHost } from "./shell-host.ts";
import { COMPILED } from "./version.ts";

export type ShellLink = {
  send(message: ToHost): void;
  /** Whether qm stays running for it: off at the start. */
  hold(on: boolean): void;
  end(): void;
  /** Settles once it has gone, however it went. */
  readonly ended: Promise<void>;
};
type Hear = (message: FromHost) => void;

/** The argument that makes `quartermaster.exe` the helper; the pipe's name follows. */
const HELPER = "--shell-helper";
/** How long a helper has to answer before `shell-host.ts` is used instead. */
const CONNECT_MS = 5000;

/**
 * The pipe of a helper the desktop app has started already: for one connection, so taken out of the environment
 * at once, where no command would see it.
 */
let offered = process.env.QM_SHELL_PIPE;
const desktopSupportsHelper = !!offered;
delete process.env.QM_SHELL_PIPE;

/** A helper went away unasked or never answered, as when security software stops it: none is tried again in this run. */
let refused = false;

/** The program with the helper in it: `QM_SHELL_HELPER` names another, or none when empty (the tests). */
function helperProgram(): string | undefined {
  if (process.platform !== "win32" || refused) return undefined;
  const named = process.env.QM_SHELL_HELPER;
  // An older desktop host won't offer a pipe or understand --shell-helper.
  // Launching it as a helper would start another desktop and another core.
  if (named === undefined && process.env.QM_APP_PID && !desktopSupportsHelper) return undefined;
  const program = named ?? (COMPILED ? join(dirname(process.execPath), "quartermaster.exe") : "");
  return program && existsSync(program) ? program : undefined;
}

export function shellLink(sandbox: boolean, hear: Hear): ShellLink {
  const waiting = sandbox || refused ? undefined : offered;
  if (waiting) offered = undefined;
  const program = waiting ? undefined : helperProgram();
  if (!waiting && !program) return hostLink(sandbox, hear);
  const pipe = waiting ?? `\\\\.\\pipe\\quartermaster-shell-${crypto.randomUUID()}`;
  if (program) {
    try {
      const child = Bun.spawn([program, HELPER, pipe, ...(sandbox ? [SANDBOXED] : [])], { env: { ...process.env, QM_SHELL_HELPER: "" }, stdin: "ignore", stdout: "ignore", stderr: "ignore", windowsHide: true });
      child.unref();
    } catch {
      refused = true;
      return hostLink(sandbox, hear);
    }
  }
  return helperLink(pipe, hear, () => hostLink(sandbox, hear));
}

/** `shell-host.ts` in a process of qm's own. */
function hostLink(sandbox: boolean, hear: Hear): ShellLink {
  const argv = [process.execPath, ...(COMPILED ? [] : [`${import.meta.dir}/shell-host.ts`]), SHELL_HOST, ...(sandbox ? [SANDBOXED] : [])];
  const child = Bun.spawn(argv, {
    env: { ...process.env },
    stdin: "ignore", stdout: "ignore", stderr: "ignore",
    windowsHide: true,
    serialization: "advanced",
    ipc: (message: FromHost) => hear(message),
  });
  child.unref();
  return {
    send: (message) => { try { child.send(message); } catch { /* it has gone: `ended` says so */ } },
    hold: (on) => (on ? child.ref() : child.unref()),
    end: () => { if (child.exitCode === null && !child.killed) child.kill(); },
    ended: child.exited.then(() => {}),
  };
}

/** The helper at `pipe`. One that does not answer in time is replaced by `instead`, which is told all that was sent. */
function helperLink(pipe: string, hear: Hear, instead: () => ShellLink): ShellLink {
  const ended = Promise.withResolvers<void>();
  let socket: Socket | undefined;
  let other: ShellLink | undefined;
  let queue: ToHost[] | undefined = [];
  let held = false;
  let over = false;
  const since = performance.now();
  // While it connects qm stays for it only if a shell is waited for, so the timer follows `held` too.
  let retry: ReturnType<typeof setTimeout> | undefined;
  const settle = () => {
    if (held) { socket?.ref(); retry?.ref(); } else { socket?.unref(); retry?.unref(); }
  };
  const join = () => {
    retry = undefined;
    const trying = connect(pipe);
    socket = trying;
    let joined = false;
    trying.once("connect", () => {
      joined = true;
      if (over) return void trying.destroy();
      for (const message of queue ?? []) trying.write(encode(message));
      queue = undefined;
    });
    trying.on("data", decoder(hear));
    trying.on("error", () => {});
    trying.once("close", () => {
      if (!over) refused ||= joined || performance.now() - since >= CONNECT_MS;
      if (joined || over) return ended.resolve();
      // Not listening yet: it is still starting.
      if (performance.now() - since < CONNECT_MS) retry = setTimeout(join, 10);
      else {
        other = instead();
        other.hold(held);
        for (const message of queue ?? []) other.send(message);
        queue = undefined;
        void other.ended.then(ended.resolve);
      }
      settle();
    });
    settle();
  };
  join();
  return {
    send: (message) => {
      if (other) other.send(message);
      else if (queue) queue.push(message);
      else socket?.write(encode(message));
    },
    hold: (on) => {
      held = on;
      if (other) other.hold(on);
      else settle();
    },
    end: () => {
      over = true;
      if (other) return other.end();
      clearTimeout(retry);
      socket?.destroy();
      if (retry) ended.resolve();
    },
    ended: ended.promise,
  };
}

// The messages as bytes: length (u32), kind (u8), id (u32), body; numbers little-endian. `shell_helper.rs` is the other side.
const TO = { start: 1, write: 2, writeAndEnd: 3, cancel: 4 };
const FROM = { started: 1, failed: 2, stdout: 3, stderr: 4, exited: 5 };

function framed(kind: number, id: number, body: Uint8Array): Buffer {
  const message = Buffer.allocUnsafe(9 + body.length);
  message.writeUInt32LE(5 + body.length, 0);
  message.writeUInt8(kind, 4);
  message.writeUInt32LE(id, 5);
  message.set(body, 9);
  return message;
}

export function encode(message: ToHost): Buffer {
  if (message.do === "write") return framed(message.end ? TO.writeAndEnd : TO.write, message.id, Buffer.from(message.text));
  if (message.do === "cancel") return framed(TO.cancel, message.id, Buffer.from([message.pipe === "stderr" ? 1 : 0]));
  const parts: Buffer[] = [];
  const number = (n: number) => { const b = Buffer.allocUnsafe(4); b.writeUInt32LE(n); parts.push(b); };
  const string = (s: string) => { const b = Buffer.from(s); number(b.length); parts.push(b); };
  string(message.cwd);
  number(message.argv.length);
  message.argv.forEach(string);
  const env = Object.entries(message.env).filter((pair): pair is [string, string] => pair[1] !== undefined);
  number(env.length);
  for (const [key, value] of env) { string(key); string(value); }
  return framed(TO.start, message.id, Buffer.concat(parts));
}

/** Takes bytes as they arrive, in whatever pieces, and hands on each whole message. */
export function decoder(hear: Hear): (bytes: Uint8Array) => void {
  let held: Uint8Array[] = [];
  let size = 0;
  return (bytes) => {
    held.push(bytes);
    size += bytes.length;
    if (size < 4) return;
    let all = held.length === 1 ? Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length) : undefined;
    // Joined only once a message is whole, so a large one arriving in pieces is copied once.
    const first = all ?? Buffer.concat(held.reduce<Uint8Array[]>((some, each) => (some.reduce((n, s) => n + s.length, 0) < 4 ? [...some, each] : some), []));
    if (size < 4 + first.readUInt32LE(0)) return;
    all ??= Buffer.concat(held);
    let at = 0;
    while (all.length - at >= 4 && all.length - at >= 4 + all.readUInt32LE(at)) {
      const end = at + 4 + all.readUInt32LE(at);
      const [kind, id, body] = [all.readUInt8(at + 4), all.readUInt32LE(at + 5), all.subarray(at + 9, end)];
      at = end;
      if (kind === FROM.started) hear({ id, started: body.readUInt32LE(0) });
      else if (kind === FROM.failed) hear({ id, failed: body.toString() });
      else if (kind === FROM.exited) hear({ id, exited: body.readInt32LE(0) >>> 0 });
      // Copied: the bytes stay with whoever reads the shell's output, after this buffer is reused.
      else if (kind === FROM.stdout || kind === FROM.stderr) hear({ id, pipe: kind === FROM.stderr ? "stderr" : "stdout", ...(body.length ? { chunk: new Uint8Array(body) } : {}) });
    }
    held = at < all.length ? [all.subarray(at)] : [];
    size = all.length - at;
  };
}
