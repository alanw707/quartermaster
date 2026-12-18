import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { fileStamp, LspClient, LspError, pathToUri, uriToPath, type LspStartOptions } from "./lsp.ts";

/**
 * The language adapter (milestone eleven, ticket 01; ADR-0025): what the code
 * tools (tickets 02–04) ask of a language, whatever server answers it. Every
 * position is the model's: a line and a column, both counted from 1, the
 * column in characters (Unicode code points) as the file reads. LSP's
 * positions (0-based, in UTF-16 code units) never leave this module.
 *
 * `LspAdapter` is the one implementation, over any language server; a
 * language is a module that says when it is present and how its server is
 * started (`src/code/typescript.ts`).
 */

/** A place in a file: 1-based line and column, the column in code points. */
export type CodePosition = { line: number; column: number };

/** A span of a file. `file` is absolute; `end` is just past the span. */
export type CodeLocation = { file: string; start: CodePosition; end: CodePosition; lineText?: string };

export type CodeDiagnostic = CodeLocation & {
  severity: "error" | "warning" | "information" | "hint";
  message: string;
  /** The checker's code, as `2322` for TypeScript's TS2322. */
  code?: string | number;
  /** Who reported it, as "ts". */
  source?: string;
};

/** One replacement of a span with new text. */
export type TextEdit = { start: CodePosition; end: CodePosition; newText: string };

/** The edits a change makes to one file, in file order. */
export type FileEdits = { file: string; edits: TextEdit[]; sourceVersion?: number; sourceText?: string };

export interface LanguageAdapter {
  /** The language's name, as "TypeScript". */
  readonly language: string;
  /** Where the symbol at a position is declared; empty when the server knows of none. */
  definition(file: string, line: number, column: number): Promise<CodeLocation[]>;
  /** Every use of the symbol at a position, its declaration included unless `includeDeclaration` is false. */
  references(file: string, line: number, column: number, options?: { includeDeclaration?: boolean }): Promise<CodeLocation[]>;
  /** The problems the checker finds in one file, or in every file of the project when `file` is left out. */
  diagnostics(file?: string): Promise<CodeDiagnostic[]>;
  /**
   * The edits that rename the symbol at a position everywhere it is used,
   * one entry per file. Nothing is written: applying them is the caller's.
   */
  rename(file: string, line: number, column: number, newName: string): Promise<FileEdits[]>;
  /**
   * Tells a running server of files changed on disk that it may not have
   * seen (the session's own writes): the server reads files it has not
   * opened itself, and may not notice a change in time. Open files are sent
   * again before every request anyway. Nothing when no server is running.
   */
  filesChanged(changes: FileChange[]): void;
  /** A revision shared by the project, including callers outside the proposed edit list. */
  sourceVersion?(): Promise<number>;
  /** Stops the server, if one was started. Any later call fails. */
  stop(): Promise<void>;
}

export type FileChange = { file: string; change: "created" | "changed" | "deleted" };

/** Why the adapter could not answer: no server, a crashed one, a timeout, or the server's own refusal. */
export class CodeIntelligenceError extends Error {
  constructor(
    message: string,
    readonly kind: "unavailable" | "crashed" | "stopped" | "timeout" | "refused",
  ) {
    super(message);
  }
}

// --- Positions ------------------------------------------------------------

/** A text's lines as LSP counts them: split at "\r\n", "\n" or "\r". */
function linesOf(text: string): string[] {
  return text.split(/\r\n|\r|\n/);
}

/** The model's position as LSP's: 0-based line, UTF-16 character. A column past the line's end is its end. */
export function toLspPosition(text: string, position: CodePosition): { line: number; character: number } {
  const lines = linesOf(text);
  const line = Math.min(Math.max(position.line - 1, 0), lines.length - 1);
  const content = lines[line] ?? "";
  let character = 0;
  let column = 1;
  for (const codePoint of content) {
    if (column >= position.column) break;
    character += codePoint.length;
    column += 1;
  }
  return { line, character };
}

/** LSP's position as the model's. */
export function fromLspPosition(text: string, position: { line: number; character: number }): CodePosition {
  return positionIn(linesOf(text), position);
}

function positionIn(lines: string[], position: { line: number; character: number }): CodePosition {
  const content = lines[position.line] ?? "";
  return { line: position.line + 1, column: [...content.slice(0, position.character)].length + 1 };
}

/** Lookup positions may be clamped for display. A replacement must point
 * to an actual UTF-16 boundary in the text that will be edited. */
function editPosition(lines: string[], position: { line: number; character: number }): CodePosition {
  const line = lines[position.line];
  const index = position.character;
  if (line === undefined || !Number.isInteger(index) || index < 0 || index > line.length ||
      (index > 0 && /[\uD800-\uDBFF]/.test(line[index - 1]!) && /[\uDC00-\uDFFF]/.test(line[index] ?? ""))) {
    throw new CodeIntelligenceError("The language server returned a stale rename position. Read the source and call rename again.", "refused");
  }
  return positionIn(lines, position);
}

/** Convert all edit positions with one line index, preserving the original
 * delimiters. Unlike a lookup, a write must never clamp a stale range. */
export function applyEdits(text: string, edits: TextEdit[]): string {
  const lines = linesOf(text);
  const starts = [0];
  for (const match of text.matchAll(/\r\n|\r|\n/g)) starts.push(match.index + match[0].length);
  const offset = (at: CodePosition) => {
    const line = lines[at.line - 1];
    if (line === undefined || at.column < 1) throw new Error("Rename position outside the file.");
    let column = 1;
    let index = starts[at.line - 1]!;
    for (const point of line) {
      if (column === at.column) break;
      index += point.length;
      column++;
    }
    if (column !== at.column) throw new Error("Rename position outside the line.");
    return index;
  };
  const spans = edits
    .map(edit => ({ from: offset(edit.start), to: offset(edit.end), newText: edit.newText }))
    .sort((a, b) => a.from - b.from);
  const result: string[] = [];
  let start = 0;
  for (const span of spans) {
    if (span.from < start || span.to < span.from) throw new Error("Invalid or overlapping rename edits.");
    result.push(text.slice(start, span.from), span.newText);
    start = span.to;
  }
  result.push(text.slice(start));
  return result.join("");
}

// --- The adapter over a language server ------------------------------------

type LspRange = { start: { line: number; character: number }; end: { line: number; character: number } };
type LspLocation = { uri: string; range: LspRange };
type LspLocationLink = { targetUri: string; targetSelectionRange: LspRange; targetRange: LspRange };
type LspDiagnostic = { range: LspRange; severity?: number; code?: string | number; source?: string; message: string };
type LspTextEdit = { range: LspRange; newText: string };
type LspWorkspaceEdit = {
  changes?: Record<string, LspTextEdit[]>;
  documentChanges?: ({ textDocument: { uri: string }; edits: LspTextEdit[] } | { kind: string })[];
};

const SEVERITY: Record<number, CodeDiagnostic["severity"]> = { 1: "error", 2: "warning", 3: "information", 4: "hint" };

/** How many times a crashed server is started again before the adapter gives up on it for the session. */
const MAX_STARTS = 3;
/** How long to wait for pushed diagnostics, from a server that cannot be asked for them. */
const PUSH_WAIT_MS = 10_000;
/** How many files' diagnostics are asked for at once, for a whole project. */
const DIAGNOSTICS_AT_ONCE = 8;

/** What a language module supplies to make an `LspAdapter`. */
export type LspLanguage = {
  language: string;
  /** The project root: the server's workspace folder, and what relative paths are resolved against. */
  root: string;
  /** The server's start options, or why there is no server to start (a missing executable). */
  server(): Promise<LspStartOptions | { unavailable: string }>;
  /** The project's own source files, for diagnostics with no file named. */
  projectFiles(): Promise<string[]>;
  sourceVersions?(): Promise<Map<string, string>>;
};

/** A path's true spelling: TypeScript 7 sends some paths in lower case on Windows. */
function truePath(file: string): string {
  try {
    return realpathSync.native(file);
  } catch {
    return file;
  }
}

/** A key comparing two spellings of a path as the file system does. */
function pathKey(file: string): string {
  const resolved = path.resolve(file);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/** A lease on a shared language server: its client, and the way to let go of it. */
type Lease = { client: LspClient; release(): Promise<void> };

/** The servers running in this process, by root and command line, with how many adapters hold each. */
const shared = new Map<string, { client: Promise<LspClient>; users: number }>();

/**
 * A language server shared by every adapter in this process over the same root and the same command line: a
 * session and its workers in one folder share one `tsc --lsp` (each is a few hundred MB). The first lease starts
 * it, the last release stops it. One that crashed or stopped is started afresh for whoever asks next, while the
 * leases on it let go of it as their adapters notice. Each adapter still keeps its own inventory and syncs files
 * before its requests; the server's copy of an open file is the disk's, whoever opened it.
 */
async function leaseServer(options: LspStartOptions): Promise<Lease> {
  const key = [pathKey(options.root), ...options.command].join("\0");
  for (let attempt = 0; ; attempt++) {
    let entry = shared.get(key);
    if (!entry) {
      const fresh = { client: LspClient.start(options), users: 0 };
      fresh.client.catch(() => {
        if (shared.get(key) === fresh) shared.delete(key);
      });
      shared.set(key, (entry = fresh));
    }
    const held = entry;
    held.users++;
    let client: LspClient;
    try {
      client = await held.client;
    } catch (error) {
      held.users--;
      throw error;
    }
    if (client.status !== "running" && attempt === 0) {
      // Gone since: the next attempt starts another, and this lease is let go of at once.
      if (shared.get(key) === held) shared.delete(key);
      if (--held.users === 0) await client.stop();
      continue;
    }
    let released = false;
    return {
      client,
      release: async () => {
        if (released) return;
        released = true;
        if (--held.users > 0) return;
        if (shared.get(key) === held) shared.delete(key);
        await client.stop();
      },
    };
  }
}

/** The `LanguageAdapter` over one language server, started on the first call and again after a crash. */
export class LspAdapter implements LanguageAdapter {
  readonly language: string;
  /** How long the last start took, in milliseconds; 0 before one. */
  startupMs = 0;
  private current: Promise<LspClient> | null = null;
  /** The last server started, once its start has finished. */
  private live: LspClient | null = null;
  private starts = 0;
  private sources?: Map<string, string>;
  private spelling = new Map<string, string>();
  private revision = 0;
  private syncing = Promise.resolve();
  private ended = false;
  private lastStartError: CodeIntelligenceError | null = null;
  /** Diagnostics a server pushed, by path key, with the client's send clock when they came; for servers that do not answer pulls. */
  private readonly pushed = new Map<string, { diagnostics: LspDiagnostic[]; at: number }>();
  private readonly pushWaiters = new Set<() => void>();
  /** This adapter's hold on its server, shared with others over the same root (`leaseServer`), and its push listener. */
  private lease: Lease | null = null;
  private unlisten: (() => void) | null = null;

  constructor(private readonly lang: LspLanguage) {
    this.language = lang.language;
  }

  /** The running server, started if there is none or the last one crashed. */
  async client(): Promise<LspClient> {
    if (this.ended) throw new CodeIntelligenceError(`The ${this.language} language server was stopped with the session.`, "stopped");
    if (this.current) {
      const client = await this.current.catch(() => null);
      if (client && client.status === "running") return client;
    }
    if (this.starts >= MAX_STARTS) {
      throw this.lastStartError ?? new CodeIntelligenceError(`The ${this.language} language server crashed ${MAX_STARTS} times; it is not started again this session.`, "unavailable");
    }
    this.starts += 1;
    this.current = this.start();
    return this.current;
  }

  private async start(): Promise<LspClient> {
    const options = await this.lang.server();
    if ("unavailable" in options) {
      this.starts = MAX_STARTS;
      this.lastStartError = new CodeIntelligenceError(options.unavailable, "unavailable");
      throw this.lastStartError;
    }
    try {
      // A server started again after a crash: the hold on the one that crashed goes first.
      this.unlisten?.();
      this.unlisten = null;
      await this.lease?.release();
      this.lease = null;
      const lease = (this.lease = await leaseServer(options));
      const client = lease.client;
      this.startupMs = client.startupMs;
      this.live = client;
      this.pushed.clear();
      this.unlisten = client.onNotification("textDocument/publishDiagnostics", (params) => {
        const p = params as { uri: string; diagnostics: LspDiagnostic[] };
        this.pushed.set(pathKey(uriToPath(p.uri)), { diagnostics: p.diagnostics, at: client.sendClock });
        for (const wake of this.pushWaiters) wake();
      });
      if (this.ended) {
        this.unlisten();
        this.lease = null;
        await lease.release();
        throw new CodeIntelligenceError(`The ${this.language} language server was stopped with the session.`, "stopped");
      }
      return client;
    } catch (error) {
      if (error instanceof CodeIntelligenceError) throw error;
      this.lastStartError = new CodeIntelligenceError((error as Error).message, "unavailable");
      throw this.lastStartError;
    }
  }

  /** Sync changes before a query and again when a preview is accepted. */
  async sourceVersion(): Promise<number> {
    if (!this.lang.sourceVersions) return this.revision;
    // Two callers must never install snapshots in the opposite order.
    const next = this.syncing.then(async () => {
      const current = await this.lang.sourceVersions!();
      const previous = this.sources;
      if (previous) {
        const changes: FileChange[] = [];
        for (const [file, stamp] of current) {
          if (previous.get(file) !== stamp) changes.push({ file, change: previous.has(file) ? "changed" : "created" });
        }
        for (const file of previous.keys()) {
          if (!current.has(file)) changes.push({ file, change: "deleted" });
        }
        if (changes.length === 0) return this.revision;
        this.filesChanged(changes);
        this.revision++;
      }
      this.spelling = new Map([...current.keys()].map(file => [pathKey(file), file]));
      this.sources = current;
      return this.revision;
    });
    this.syncing = next.then(() => {}, () => {});
    try {
      return await next;
    } catch (error) {
      throw new CodeIntelligenceError("Could not check the project's current source files. " + (error as Error).message, "refused");
    }
  }

  /**
   * Runs one request against the file's current text on disk, turning the
   * client's errors into the adapter's. Every open file is synced first
   * (`syncAll`, unless the caller just did), and the file is opened
   * (`open`, unless the request works on a file the server reads itself).
   */
  private async withFile<T>(
    file: string,
    run: (client: LspClient, uri: string, text: string) => Promise<T>,
    { open = true, syncAll = true }: { open?: boolean; syncAll?: boolean } = {},
  ): Promise<T> {
    const absolute = path.resolve(this.lang.root, file);
    if (!existsSync(absolute)) throw new CodeIntelligenceError(`No such file: ${absolute}`, "refused");
    const client = await this.client();
    try {
      if (syncAll) {
        await this.sourceVersion();
        client.syncOpenFiles();
      }
      const uri = open ? client.syncFile(absolute).uri : pathToUri(absolute);
      return await run(client, uri, readFileSync(absolute, "utf8"));
    } catch (error) {
      throw this.translate(error);
    }
  }

  private translate(error: unknown): Error {
    if (!(error instanceof LspError)) return error as Error;
    const name = `The ${this.language} language server`;
    switch (error.kind) {
      case "crashed":
        return new CodeIntelligenceError(`${name} crashed; it starts again on the next call. ${error.message}`, "crashed");
      case "timeout":
        return new CodeIntelligenceError(error.message, "timeout");
      case "stopped":
        return new CodeIntelligenceError(`${name} was stopped.`, "stopped");
      case "start":
        return new CodeIntelligenceError(error.message, "unavailable");
      default:
        return new CodeIntelligenceError(error.message, "refused");
    }
  }

  /** Read each file once per answer, in bounded batches off the event loop.
   * The disk inventory already has the spelling of local paths on Windows. */
  private async documents(uris: string[]) {
    const files = new Map<string, { file: string; text: string; lines: string[] }>();
    for (let i = 0; i < uris.length; i += 32) {
      await Promise.all(uris.slice(i, i + 32).map(async uri => {
        const raw = uriToPath(uri);
        const file = this.spelling.get(pathKey(raw)) ?? truePath(raw);
        const text = await readFile(file, "utf8");
        files.set(uri, { file, text, lines: linesOf(text) });
      }));
    }
    return files;
  }

  /**
   * Whether the source inventory moved on, or one of `files` changed, since the inventory a lookup started from
   * (`revision`): its answer is only as good as the texts it was read against. Only these files are looked at, not
   * the whole project again; one outside the inventory (a library's declarations) is not the project's to check.
   */
  private changedSince(revision: number, files: Iterable<string>): boolean {
    if (revision !== this.revision) return true;
    if (!this.lang.sourceVersions || !this.sources) return false;
    for (const file of files) {
      const known = this.spelling.get(pathKey(file));
      if (known === undefined) continue;
      try {
        if (fileStamp(known) !== this.sources.get(known)) return true;
      } catch {
        return true;
      }
    }
    return false;
  }

  private async locations(found: LspLocation[], revision: number): Promise<CodeLocation[]> {
    const docs = await this.documents([...new Set(found.map(l => l.uri))]);
    if (this.changedSince(revision, [...docs.values()].map((doc) => doc.file))) {
      throw new CodeIntelligenceError("Source files changed during lookup. Run the lookup again.", "refused");
    }
    return found.map(({ uri, range }) => {
      const { file, lines } = docs.get(uri)!;
      return {
        file,
        start: positionIn(lines, range.start),
        end: positionIn(lines, range.end),
        lineText: lines[range.start.line] ?? "",
      };
    });
  }

  async definition(file: string, line: number, column: number): Promise<CodeLocation[]> {
    return this.withFile(file, async (client, uri, text) => {
      const revision = this.revision;
      const result = await client.request<LspLocation | (LspLocation | LspLocationLink)[] | null>("textDocument/definition", {
        textDocument: { uri },
        position: toLspPosition(text, { line, column }),
      });
      const list = result === null ? [] : Array.isArray(result) ? result : [result];
      return this.locations(list.map((item) => ("targetUri" in item ? { uri: item.targetUri, range: item.targetSelectionRange } : item)), revision);
    });
  }

  async references(file: string, line: number, column: number, options: { includeDeclaration?: boolean } = {}): Promise<CodeLocation[]> {
    return this.withFile(file, async (client, uri, text) => {
      const revision = this.revision;
      const result = await client.request<LspLocation[] | null>("textDocument/references", {
        textDocument: { uri },
        position: toLspPosition(text, { line, column }),
        context: { includeDeclaration: options.includeDeclaration ?? true },
      });
      return this.locations(result ?? [], revision);
    });
  }

  async diagnostics(file?: string): Promise<CodeDiagnostic[]> {
    if (file !== undefined) return this.diagnosticsOf(path.resolve(this.lang.root, file), {});
    // A server that answers pulls is asked about files it reads itself, so
    // a whole project is not opened; one that only pushes has to open each.
    const files = await this.lang.projectFiles();
    const client = await this.client();
    try {
      await this.sourceVersion();
      client.syncOpenFiles();
    } catch (error) {
      throw this.translate(error);
    }
    const pull = Boolean(client.capabilities.diagnosticProvider);
    const all: CodeDiagnostic[] = [];
    for (let at = 0; at < files.length; at += DIAGNOSTICS_AT_ONCE) {
      const batch = files.slice(at, at + DIAGNOSTICS_AT_ONCE).map((one) => this.diagnosticsOf(one, { open: !pull, syncAll: false }));
      for (const found of await Promise.all(batch)) all.push(...found);
    }
    return all;
  }

  private async diagnosticsOf(file: string, options: { open?: boolean; syncAll?: boolean }): Promise<CodeDiagnostic[]> {
    const run = async (client: LspClient, uri: string, text: string): Promise<CodeDiagnostic[]> => {
      let items: LspDiagnostic[];
      if (client.capabilities.diagnosticProvider) {
        const report = await client.request<{ kind: string; items?: LspDiagnostic[] }>("textDocument/diagnostic", { textDocument: { uri } });
        items = report?.items ?? [];
      } else {
        items = await this.pushedFor(client, file);
      }
      const absolute = truePath(path.resolve(file));
      return items.map((d) => ({
        file: absolute,
        start: fromLspPosition(text, d.range.start),
        end: fromLspPosition(text, d.range.end),
        severity: SEVERITY[d.severity ?? 1] ?? "error",
        message: d.message,
        ...(d.code !== undefined ? { code: d.code } : {}),
        ...(d.source !== undefined ? { source: d.source } : {}),
      }));
    };
    return this.withFile(file, run, options);
  }

  /**
   * For a server that only pushes: the last diagnostics it pushed for the
   * file after its text was last sent, waiting for them if none came yet, or
   * what it pushed before if nothing comes in time.
   */
  private async pushedFor(client: LspClient, file: string): Promise<LspDiagnostic[]> {
    const key = pathKey(file);
    const sent = client.sentAt(file) ?? 0;
    const deadline = Date.now() + PUSH_WAIT_MS;
    while ((this.pushed.get(key)?.at ?? -1) < sent && Date.now() < deadline) {
      await new Promise<void>((resolve) => {
        const wake = () => {
          this.pushWaiters.delete(wake);
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(wake, deadline - Date.now());
        this.pushWaiters.add(wake);
      });
    }
    return this.pushed.get(key)?.diagnostics ?? [];
  }

  async rename(file: string, line: number, column: number, newName: string): Promise<FileEdits[]> {
    return this.withFile(file, async (client, uri, text) => {
      const revision = this.revision;
      const position = toLspPosition(text, { line, column });
      const renameProvider = client.capabilities.renameProvider as boolean | { prepareProvider?: boolean } | undefined;
      if (typeof renameProvider === "object" && renameProvider.prepareProvider) {
        const prepared = await client.request("textDocument/prepareRename", { textDocument: { uri }, position });
        if (prepared === null) throw new CodeIntelligenceError(`Nothing to rename at line ${line}, column ${column}.`, "refused");
      }
      const edit = await client.request<LspWorkspaceEdit | null>("textDocument/rename", { textDocument: { uri }, position, newName });
      if (edit === null) throw new CodeIntelligenceError(`Nothing to rename at line ${line}, column ${column}.`, "refused");
      const byUri = new Map<string, LspTextEdit[]>(Object.entries(edit.changes ?? {}));
      for (const change of edit.documentChanges ?? []) {
        if (!("textDocument" in change)) throw new CodeIntelligenceError(`The rename would ${change.kind} a file, which is not supported.`, "refused");
        byUri.set(change.textDocument.uri, [...(byUri.get(change.textDocument.uri) ?? []), ...change.edits]);
      }
      const docs = await this.documents([...byUri.keys()]);
      if (this.changedSince(revision, [...docs.values()].map((doc) => doc.file))) {
        throw new CodeIntelligenceError("Source files changed during the rename. Nothing was changed. Call rename again.", "refused");
      }
      return [...byUri].map(([editUri, edits]) => {
        const { file: target, text: targetText, lines } = docs.get(editUri)!;
        if (this.lang.sourceVersions && !this.spelling.has(pathKey(target))) {
          throw new CodeIntelligenceError("Cannot verify a rename target outside this project’s source inventory. Use grep and read instead.", "refused");
        }
        return {
          file: target,
          sourceText: targetText,
          sourceVersion: revision,
          edits: edits
            .map((e) => ({ start: editPosition(lines, e.range.start), end: editPosition(lines, e.range.end), newText: e.newText }))
            .sort((a, b) => a.start.line - b.start.line || a.start.column - b.start.column),
        };
      });
    });
  }

  filesChanged(changes: FileChange[]): void {
    if (changes.length === 0 || !this.current) return;
    const type = { created: 1, changed: 2, deleted: 3 } as const;
    const tell = (client: LspClient) => {
      if (client.status !== "running") return;
      client.notify("workspace/didChangeWatchedFiles", {
        changes: changes.map((c) => ({ uri: pathToUri(path.resolve(this.lang.root, c.file)), type: type[c.change] })),
      });
    };
    // Sent before this returns when the server is up, so no request made after it can overtake it.
    if (this.live) tell(this.live);
    else void this.current.then(tell).catch(() => {});
  }

  /** Lets go of the server: it stops once no other adapter in this process holds it. */
  async stop(): Promise<void> {
    this.ended = true;
    await this.current?.catch(() => null);
    this.current = null;
    this.live = null;
    this.unlisten?.();
    this.unlisten = null;
    const lease = this.lease;
    this.lease = null;
    await lease?.release();
  }
}

