import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

/**
 * A Language Server Protocol client (milestone eleven, ticket 01; ADR-0025):
 * JSON-RPC 2.0 over a server's stdin and stdout, each message framed by a
 * `Content-Length` header. One `LspClient` is one server process for one
 * project root. It speaks only what the code tools need: `initialize`, the
 * text document requests, files opened from disk, and a clean stop.
 *
 * A server that exits without being stopped is crashed: every request
 * waiting on it fails with an `LspError` naming its exit code and the last
 * lines of its stderr, and so does every later request. The client is not
 * restarted in place; its owner starts a new one (`src/code/typescript.ts`).
 */

/** Why a request failed: the server crashed or stopped, timed out, or answered with an error. */
export class LspError extends Error {
  constructor(
    message: string,
    readonly kind: "crashed" | "stopped" | "timeout" | "response" | "start",
    readonly code?: number,
  ) {
    super(message);
  }
}

/** A JSON-RPC message as read off the wire: a request, a notification or a response. */
export type RpcMessage = {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
};

/** One message as it goes on the wire: its header, a blank line, its JSON as UTF-8. */
export function frame(message: object): Uint8Array {
  const body = new TextEncoder().encode(JSON.stringify(message));
  const header = new TextEncoder().encode(`Content-Length: ${body.byteLength}\r\n\r\n`);
  const out = new Uint8Array(header.byteLength + body.byteLength);
  out.set(header, 0);
  out.set(body, header.byteLength);
  return out;
}

const HEADER_END = [13, 10, 13, 10];

/**
 * Reads framed messages from a byte stream that arrives in chunks of any
 * size: a chunk may hold part of a header, several messages, or end inside a
 * multi-byte character. Lengths are bytes, so the body is decoded only once
 * it is whole.
 */
export class FrameReader {
  private buffer = new Uint8Array(0);

  /** Adds a chunk and returns every message it completed, in order. */
  push(chunk: Uint8Array): RpcMessage[] {
    const joined = new Uint8Array(this.buffer.byteLength + chunk.byteLength);
    joined.set(this.buffer, 0);
    joined.set(chunk, this.buffer.byteLength);
    this.buffer = joined;
    const messages: RpcMessage[] = [];
    for (;;) {
      const end = indexOf(this.buffer, HEADER_END);
      if (end < 0) break;
      const header = new TextDecoder().decode(this.buffer.subarray(0, end));
      const match = /^content-length:\s*(\d+)\s*$/im.exec(header);
      if (!match) throw new Error(`An LSP message header has no Content-Length: ${JSON.stringify(header)}`);
      const length = Number(match[1]);
      const start = end + HEADER_END.length;
      if (this.buffer.byteLength < start + length) break;
      const body = new TextDecoder().decode(this.buffer.subarray(start, start + length));
      this.buffer = this.buffer.slice(start + length);
      messages.push(JSON.parse(body) as RpcMessage);
    }
    return messages;
  }
}

function indexOf(haystack: Uint8Array, needle: number[]): number {
  outer: for (let i = 0; i + needle.length <= haystack.byteLength; i++) {
    for (let j = 0; j < needle.length; j++) if (haystack[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}

/** A file's URI as the client sends it. */
export function pathToUri(file: string): string {
  return pathToFileURL(path.resolve(file)).href;
}

/**
 * A `file:` URI as a path. Servers differ in how they write a Windows drive
 * (`file:///D:/x`, `file:///d%3A/x`), so the drive letter comes back upper
 * case whichever way it was sent.
 */
export function uriToPath(uri: string): string {
  const url = new URL(uri);
  if (url.protocol !== "file:") throw new Error(`Not a file URI: ${uri}`);
  let pathname = decodeURIComponent(url.pathname);
  if (/^\/[A-Za-z]:/.test(pathname)) pathname = pathname[1]!.toUpperCase() + pathname.slice(2);
  return path.resolve(pathname);
}

export type LspStartOptions = {
  /** The server's command line, its executable first. */
  command: string[];
  /** The project root: the server's working folder and the one workspace folder. */
  root: string;
  /** The `languageId` of opened files, by extension (".ts" → "typescript"). */
  languageIds: Record<string, string>;
  /** How long `initialize` may take. Default 30 s. */
  startTimeoutMs?: number;
  /** How long any other request may take. Default 30 s. */
  requestTimeoutMs?: number;
  initializationOptions?: unknown;
  /** What `workspace/configuration` answers, by section (`"typescript"`, `"js/ts"`); a section not here is null. */
  settings?: Record<string, unknown>;
};

/** How much of a server's stderr is kept, and how many of its last lines an error shows. */
const STDERR_KEPT = 8000;
const STDERR_LINES = 12;

type Pending = { method: string; resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> };

/** What the client tells the server it can do: the four features the tools use, and nothing it would have to act on. */
const CLIENT_CAPABILITIES = {
  general: { positionEncodings: ["utf-16"] },
  textDocument: {
    synchronization: { dynamicRegistration: false, didSave: false, willSave: false, willSaveWaitUntil: false },
    definition: { dynamicRegistration: false, linkSupport: false },
    references: { dynamicRegistration: false },
    rename: { dynamicRegistration: false, prepareSupport: true },
    publishDiagnostics: { relatedInformation: false, versionSupport: true },
    diagnostic: { dynamicRegistration: false, relatedDocumentSupport: false },
  },
  workspace: {
    workspaceFolders: true,
    configuration: true,
    workspaceEdit: { documentChanges: false },
    didChangeWatchedFiles: { dynamicRegistration: false },
  },
  window: { workDoneProgress: false },
};

/** A started language server. */
/**
 * What a file's stat says of its content: size, modification and change times to the nanosecond, and inode. Throws for
 * a file that is not there. The same stamp means the same bytes as far as the file system can say.
 */
export function fileStamp(file: string): string {
  const info = statSync(file, { bigint: true });
  return [info.ino, info.size, info.mtimeNs, info.ctimeNs].join("/");
}

export class LspClient {
  /** What the server said it can do, from its `initialize` result. */
  capabilities: Record<string, unknown> = {};
  /** How long the server took from spawn to `initialized`, in milliseconds. */
  startupMs = 0;
  private state: "starting" | "running" | "stopping" | "stopped" | "crashed" = "starting";
  private exitError: LspError | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly handlers = new Map<string, Set<(params: unknown) => void>>();
  /**
   * Each open file's URI, version, the text the server was last given, and when (`sends` at the time), with the
   * file's stamp (size, times, inode) when that text was read: a file whose stamp is the same is not read again.
   */
  private readonly open = new Map<string, { version: number; text: string; sentAt: number; stamp: string }>();
  /** How many file texts have been sent, a clock for `sentAt`. */
  private sends = 0;
  private stderr = "";
  private readonly exited: Promise<number>;
  /** A process that exits without stopping the server (`process.exit` after a second Ctrl+C) leaves none behind. */
  private readonly killOnExit = () => this.kill();

  private constructor(
    private readonly child: Bun.Subprocess<"pipe", "pipe", "pipe">,
    private readonly options: LspStartOptions,
  ) {
    this.exited = child.exited;
    void this.readStdout();
    void this.readStderr();
    void this.exited.then((code) => this.onExit(code));
    process.on("exit", this.killOnExit);
  }

  /** Spawns the server and runs `initialize` and `initialized`; a server that cannot start throws an `LspError` of kind "start". */
  static async start(options: LspStartOptions): Promise<LspClient> {
    const started = performance.now();
    let child: Bun.Subprocess<"pipe", "pipe", "pipe">;
    try {
      child = Bun.spawn(options.command, { cwd: options.root, stdin: "pipe", stdout: "pipe", stderr: "pipe", windowsHide: true });
    } catch (error) {
      throw new LspError(`The language server ${options.command[0]} could not start: ${(error as Error).message}`, "start");
    }
    const client = new LspClient(child, options);
    try {
      const root = path.resolve(options.root);
      const result = (await client.request(
        "initialize",
        {
          processId: process.pid,
          clientInfo: { name: "quartermaster" },
          rootUri: pathToUri(root),
          workspaceFolders: [{ uri: pathToUri(root), name: path.basename(root) }],
          capabilities: CLIENT_CAPABILITIES,
          initializationOptions: options.initializationOptions,
        },
        options.startTimeoutMs ?? 30_000,
      )) as { capabilities?: Record<string, unknown> };
      client.capabilities = result?.capabilities ?? {};
      client.notify("initialized", {});
      client.state = "running";
      client.startupMs = Math.round(performance.now() - started);
      return client;
    } catch (error) {
      client.kill();
      const e = error as LspError;
      throw new LspError(`The language server did not start: ${e.message}`, "start", e.code);
    }
  }

  /** "running" until it is stopped or it exits on its own ("crashed"). */
  get status(): "starting" | "running" | "stopping" | "stopped" | "crashed" {
    return this.state;
  }

  get pid(): number {
    return this.child.pid;
  }

  /** Sends a request and waits for its result, at most `timeoutMs` (default the client's request timeout). */
  request<T = unknown>(method: string, params: unknown, timeoutMs?: number): Promise<T> {
    if (this.exitError) return Promise.reject(this.exitError);
    if (this.state === "stopping" || this.state === "stopped") return Promise.reject(new LspError("The language server was stopped.", "stopped"));
    const id = this.nextId++;
    const limit = timeoutMs ?? this.options.requestTimeoutMs ?? 30_000;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.notify("$/cancelRequest", { id });
        reject(new LspError(`The language server did not answer ${method} within ${Math.round(limit / 1000)} s.`, "timeout"));
      }, limit);
      this.pending.set(id, { method, resolve: resolve as (value: unknown) => void, reject, timer });
      this.write({ jsonrpc: "2.0", id, method, params });
    });
  }

  /** Sends a notification (params undefined: none sent); nothing comes back. Ignored once the server is gone. */
  notify(method: string, params: unknown): void {
    if (this.state === "stopping" || this.state === "stopped" || this.state === "crashed") return;
    this.write({ jsonrpc: "2.0", method, params });
  }

  /** Calls `handler` with the params of every notification `method` the server sends; returns a function that removes it. */
  onNotification(method: string, handler: (params: unknown) => void): () => void {
    let set = this.handlers.get(method);
    if (!set) this.handlers.set(method, (set = new Set()));
    set.add(handler);
    return () => set.delete(handler);
  }

  /**
   * Makes the server's copy of a file match the disk: `didOpen` the first
   * time, `didChange` with the whole text when it has changed since. Returns
   * the file's URI and whether anything was sent.
   */
  syncFile(file: string): { uri: string; version: number; changed: boolean } {
    const uri = pathToUri(file);
    const stamp = fileStamp(file);
    const known = this.open.get(uri);
    if (known && known.stamp === stamp) return { uri, version: known.version, changed: false };
    const text = readFileSync(file, "utf8");
    if (!known) {
      const languageId = this.options.languageIds[path.extname(file).toLowerCase()] ?? "plaintext";
      this.open.set(uri, { version: 1, text, sentAt: ++this.sends, stamp });
      this.notify("textDocument/didOpen", { textDocument: { uri, languageId, version: 1, text } });
      return { uri, version: 1, changed: true };
    }
    known.stamp = stamp;
    if (known.text === text) return { uri, version: known.version, changed: false };
    known.version += 1;
    known.text = text;
    known.sentAt = ++this.sends;
    this.notify("textDocument/didChange", { textDocument: { uri, version: known.version }, contentChanges: [{ text }] });
    return { uri, version: known.version, changed: true };
  }

  /** Brings every open file up to date from disk, reading only those whose stamp changed and sending the ones whose text did; a file that is gone is closed. */
  syncOpenFiles(): void {
    for (const uri of [...this.open.keys()]) {
      const file = uriToPath(uri);
      try {
        this.syncFile(file);
      } catch {
        this.closeFile(file);
      }
    }
  }

  /** Tells the server a file is no longer open; it reads it from disk again. */
  closeFile(file: string): void {
    const uri = pathToUri(file);
    if (!this.open.delete(uri)) return;
    this.notify("textDocument/didClose", { textDocument: { uri } });
  }

  /** The send clock now: a file whose `sentAt` is at or before it was sent no later than now. */
  get sendClock(): number {
    return this.sends;
  }

  /** When a file's text was last sent, on the send clock; undefined for a file not open. */
  sentAt(file: string): number | undefined {
    return this.open.get(pathToUri(file))?.sentAt;
  }

  /** The open files' paths. */
  openFiles(): string[] {
    return [...this.open.keys()].map(uriToPath);
  }

  /** `shutdown` then `exit`, killing the process if it has not exited within `graceMs`. */
  stop(graceMs = 3000): Promise<void> {
    return this.stopping ??= this.shutdown(graceMs);
  }

  private stopping?: Promise<void>;

  private async shutdown(graceMs: number): Promise<void> {
    if (this.state === "stopped" || this.state === "crashed") return;
    this.state = "stopping";
    try {
      const id = this.nextId++;
      const answered = new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, graceMs);
        this.pending.set(id, { method: "shutdown", resolve: () => resolve(), reject: () => resolve(), timer });
      });
      // No params at all: TypeScript 7 refuses `"params": null` on shutdown.
      this.write({ jsonrpc: "2.0", id, method: "shutdown" });
      await answered;
      if (this.child.exitCode === null && !this.exitError) {
        this.write({ jsonrpc: "2.0", method: "exit" });
        // Keep the exit deadline active even if the peer stops draining stdin.
        void Promise.resolve(this.child.stdin.end()).catch(() => this.kill());
      }
    } catch {
      // The pipe is already closed: the process is on its way out.
    }
    const exited = await Promise.race([this.exited.then(() => true), Bun.sleep(graceMs).then(() => false)]);
    if (!exited) this.kill();
    await this.exited;
    this.state = "stopped";
  }

  /** Ends the process at once, without `shutdown`. */
  kill(): void {
    try {
      this.child.kill();
    } catch {
      // Already gone.
    }
  }

  private write(message: object): void {
    try {
      if (this.exitError || this.child.exitCode !== null) return;
      // Bun can report a closed pipe asynchronously under backpressure.
      // A broken transport cannot answer pending requests. Let onExit reject them.
      const written = this.child.stdin.write(frame(message));
      if (written instanceof Promise) void written.catch(() => this.kill());
      const flushed = this.child.stdin.flush();
      if (flushed instanceof Promise) void flushed.catch(() => this.kill());
    } catch {
      // The process has exited; `onExit` fails what was waiting.
    }
  }

  private async readStdout(): Promise<void> {
    const reader = new FrameReader();
    try {
      for await (const chunk of this.child.stdout) {
        for (const message of reader.push(chunk)) this.dispatch(message);
      }
    } catch {
      // A stream that breaks is an exit; `onExit` reports it.
    }
  }

  private async readStderr(): Promise<void> {
    const decoder = new TextDecoder();
    try {
      for await (const chunk of this.child.stderr) {
        this.stderr = (this.stderr + decoder.decode(chunk, { stream: true })).slice(-STDERR_KEPT);
      }
    } catch {
      // Gone with the process.
    }
  }

  private dispatch(message: RpcMessage): void {
    if (message.method !== undefined && message.id !== undefined && message.id !== null) {
      this.answerServerRequest(message.id, message.method, message.params);
      return;
    }
    if (message.method !== undefined) {
      for (const handler of this.handlers.get(message.method) ?? []) handler(message.params);
      return;
    }
    if (typeof message.id !== "number") return;
    const waiting = this.pending.get(message.id);
    if (!waiting) return;
    this.pending.delete(message.id);
    clearTimeout(waiting.timer);
    if (message.error) waiting.reject(new LspError(`${waiting.method}: ${message.error.message}`, "response", message.error.code));
    else waiting.resolve(message.result ?? null);
  }

  /** The few requests a server makes of its client, answered so it never waits; anything else is "method not found". */
  private answerServerRequest(id: number | string, method: string, params: unknown): void {
    const reply = (result: unknown) => this.write({ jsonrpc: "2.0", id, result });
    switch (method) {
      case "workspace/configuration": {
        const items = (params as { items?: { section?: string }[] } | null)?.items ?? [];
        reply(items.map((item) => (item.section !== undefined ? (this.options.settings?.[item.section] ?? null) : null)));
        return;
      }
      case "workspace/workspaceFolders": {
        const root = path.resolve(this.options.root);
        reply([{ uri: pathToUri(root), name: path.basename(root) }]);
        return;
      }
      case "client/registerCapability":
      case "client/unregisterCapability":
      case "window/workDoneProgress/create":
      case "workspace/diagnostic/refresh":
      case "workspace/semanticTokens/refresh":
      case "workspace/inlayHint/refresh":
      case "workspace/codeLens/refresh":
        reply(null);
        return;
      default:
        this.write({ jsonrpc: "2.0", id, error: { code: -32601, message: `Unhandled method ${method}` } });
    }
  }

  private onExit(code: number): void {
    process.off("exit", this.killOnExit);
    const expected = this.state === "stopping" || this.state === "stopped";
    this.state = expected ? "stopped" : "crashed";
    const lines = this.stderr.trimEnd().split(/\r?\n/).slice(-STDERR_LINES).join("\n");
    this.exitError = expected
      ? new LspError("The language server was stopped.", "stopped", code)
      : new LspError(`The language server exited unexpectedly (exit code ${code}).${lines ? `\n${lines}` : ""}`, "crashed", code);
    for (const [id, waiting] of this.pending) {
      clearTimeout(waiting.timer);
      if (waiting.method === "shutdown") waiting.resolve(null);
      else waiting.reject(this.exitError);
      this.pending.delete(id);
    }
  }
}
