import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import pkg from "../../package.json";
import { sessionsDir } from "../paths.ts";
import type { SessionEvent } from "../record.ts";

/**
 * The Output Store (milestone seven): every tool result's full text, kept
 * outside the record and outside the prompt, so a preview rule can show the
 * model less while nothing is lost. The developer, the model (through its
 * path) and a replay (by its SHA-256) can all get the whole of it back.
 *
 * A small interface so another store can replace the file-backed one later;
 * the rules only ever see what `put` returns.
 */
export type Stored = {
  /** SHA-256 of the UTF-8 text, hex: the output's name, recorded in `details.shown`. */
  sha256: string;
  chars: number;
  /** Where the model and the developer can read it. */
  path: string;
};

/** The tool call a result was stored for: what the index keeps beside the hash. */
export type StoredFrom = { toolCallId: string; toolName: string };

/** A stored output `find` found, with the calls the index knows stored it (none when the index cannot say). */
export type Found = { sha256: string; path: string; from: (StoredFrom & { storedAt: string })[] };

export interface OutputStore {
  /** Keep `text`, once: the same text is stored once per session. `from`, the call it came from, is indexed. */
  put(text: string, from?: StoredFrom): Stored;
  /** The text stored under `sha256`, or undefined when it is not here (a record from before the store). */
  get(sha256: string): string | undefined;
  /** Where the text stored under `sha256` is (or would be) kept, without writing anything: for a replay. */
  pathOf(sha256: string): string;
  /**
   * The stored output `ref` names: its full SHA-256, a prefix of 8 or more characters of it, or the path
   * the model was shown. Undefined when it is not here; throws `OutputRefError` when `ref` cannot name one
   * of this store's outputs (too short, more than one fits, or a path elsewhere).
   */
  find(ref: string): Found | undefined;
  /** Let go of what the store holds open (the index): the session is ending. */
  close(): void;
}

/** A reference to a stored output that cannot be used; the message says what to give instead. */
export class OutputRefError extends Error {}

/** A session's outputs folder: `<sessionsDir>/<sessionId>.outputs/`, beside its record. */
export function outputsDir(sessionId: string): string {
  return join(sessionsDir(), `${sessionId}.outputs`);
}

export const sha256Of = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

/** `store`, with every `put` indexed as coming from the call `from`: what the preview step is given for one result. */
export function storingFor(store: OutputStore, from: StoredFrom): OutputStore {
  return {
    put: (text) => store.put(text, from),
    get: (sha256) => store.get(sha256),
    pathOf: (sha256) => store.pathOf(sha256),
    find: (ref) => store.find(ref),
    close: () => store.close(),
  };
}

/** The index's file, inside the outputs folder: moved to the trash with it, and deleted with it (ADR-0019). */
export const INDEX_FILE = "index.db";

/** Bumped when the table changes: an index of another version is dropped and rebuilt. */
const INDEX_VERSION = 1;

const STORED_NAME = /^[0-9a-f]{64}\.txt$/;

/** Lines in a text, as `read` counts them: a last line break ends a line, it does not start one. */
export function lineCount(text: string): number {
  if (text === "") return 0;
  return text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
}

type Row = { tool_call_id: string | null; tool_name: string | null; stored_at: string };

/**
 * The store as files, `<dir>/<sha256>.txt`, each written once and never
 * changed, with a SQLite index beside them (`index.db`, milestone 7B): one row
 * per stored result, naming the tool call, the tool, the hash, its size in
 * characters and lines, when it was stored and by which version.
 *
 * The files are the truth; the index is derived. It is rebuilt from the
 * folder and the session's record (`events`) when it is missing, damaged or
 * of another version, and when it cannot be used at all the store goes on
 * with the files alone: nothing a request is built from needs it. It is
 * opened for each use and closed straight after, so the folder can always be
 * moved or deleted, even when a session ends without closing its store
 * (Windows keeps an open file locked). An open costs about a millisecond;
 * results come seconds apart.
 */
export class FileOutputStore implements OutputStore {
  /** Set once the index could not be opened or rebuilt: the files alone serve from then on. */
  private indexGone = false;

  constructor(
    readonly dir: string,
    private readonly options: { events?: () => readonly SessionEvent[] } = {},
  ) {}

  put(text: string, from?: StoredFrom): Stored {
    const sha256 = sha256Of(text);
    const path = this.pathOf(sha256);
    let written = false;
    const write = () => {
      if (!existsSync(path)) {
        mkdirSync(this.dir, { recursive: true });
        // Written whole under another name, then renamed: a reader never sees half an output.
        const part = `${path}.${process.pid}.part`;
        writeFileSync(part, text, "utf8");
        renameSync(part, path);
      }
      written = true;
    };
    // Only a result the runner stores for a call is indexed: a replay or a test putting text leaves no index behind.
    // The index is opened once: opened (and when new, built) before this output is written, so a rebuild
    // cannot take it for one the record lost, and the row added in the same open.
    let failed: { error: unknown } | undefined;
    if (from) this.indexed((db) => {
      if (!written) {
        try {
          write();
        } catch (error) {
          // The output's own failure, not the index's: it must not make the index be rebuilt.
          failed = { error };
          return;
        }
      }
      insert(db, { ...from, sha256, chars: text.length, lines: lineCount(text), storedAt: new Date().toISOString() });
    });
    const failure = failed as { error: unknown } | undefined;
    if (failure) throw failure.error;
    if (!written) write();
    return { sha256, chars: text.length, path };
  }

  get(sha256: string): string | undefined {
    if (!/^[0-9a-f]{64}$/.test(sha256)) return undefined;
    const path = this.pathOf(sha256);
    return existsSync(path) ? readFileSync(path, "utf8") : undefined;
  }

  pathOf(sha256: string): string {
    return join(this.dir, `${sha256}.txt`);
  }

  find(ref: string): Found | undefined {
    const given = ref.trim();
    let sha256: string;
    if (/^[0-9a-fA-F]+$/.test(given)) {
      const prefix = given.toLowerCase();
      if (prefix.length < 8) throw new OutputRefError(`${given} is too short to name a stored output: give its full sha256, at least 8 characters of it, or its path.`);
      if (prefix.length > 64) return undefined;
      if (prefix.length === 64) sha256 = prefix;
      else {
        // The folder, not the index, says what is stored: a damaged or partial index cannot hide an output.
        const fits = this.storedHashes().filter((hash) => hash.startsWith(prefix));
        if (fits.length === 0) return undefined;
        if (fits.length > 1) throw new OutputRefError(`${given} fits ${fits.length} stored outputs (${fits.map((hash) => hash.slice(0, 12)).join(", ")}): give more of the sha256.`);
        sha256 = fits[0]!;
      }
    } else {
      // A path, as a notice or a "not resent" line gave it: only a stored output's file in this folder.
      const full = isAbsolute(given) ? resolve(given) : resolve(this.dir, given);
      const name = relative(resolve(this.dir), full);
      if (!STORED_NAME.test(name.toLowerCase())) {
        throw new OutputRefError(`${given} is not one of this session's stored outputs: give the sha256 or the path from a shortened result's notice or a "not resent" line.`);
      }
      sha256 = name.slice(0, 64).toLowerCase();
    }
    const path = this.pathOf(sha256);
    if (!existsSync(path)) return undefined;
    const rows = this.indexed((db) => db.query("SELECT tool_call_id, tool_name, stored_at FROM results WHERE sha256 = ? ORDER BY id").all(sha256) as Row[]) ?? [];
    const from = rows.filter((row) => row.tool_call_id !== null && row.tool_name !== null).map((row) => ({ toolCallId: row.tool_call_id!, toolName: row.tool_name!, storedAt: row.stored_at }));
    return { sha256, path, from };
  }

  /** Stop indexing: a result stored after the session ended is kept as a file only. */
  close(): void {
    this.indexGone = true;
  }

  /** The hashes of the outputs in the folder. */
  private storedHashes(): string[] {
    try {
      return readdirSync(this.dir).filter((name) => STORED_NAME.test(name)).map((name) => name.slice(0, 64));
    } catch {
      return [];
    }
  }

  /**
   * Run `use` on the index, opening (and when need be rebuilding) it first
   * and closing it after. A failure is the index's, never the session's: the
   * index is rebuilt once, and if that fails too it is given up for this
   * store; undefined then.
   */
  private indexed<T>(use: (db: Database) => T): T | undefined {
    for (let attempt = 0; attempt < 2 && !this.indexGone; attempt++) {
      let db: Database | undefined;
      try {
        db = this.openIndex(attempt > 0);
        return use(db);
      } catch {
        if (attempt > 0) this.indexGone = true;
      } finally {
        try {
          db?.close();
        } catch {
          // Closing is letting go: nothing to do about a failure.
        }
      }
    }
    return undefined;
  }

  /** Open the index, building it from the folder and the record when it is new, of another version, or `afresh`. */
  private openIndex(afresh: boolean): Database {
    if (!existsSync(this.dir)) mkdirSync(this.dir, { recursive: true });
    const file = join(this.dir, INDEX_FILE);
    if (afresh) for (const suffix of ["", "-journal"]) rmSync(file + suffix, { force: true });
    const db = new Database(file, { create: true });
    try {
      db.run("PRAGMA busy_timeout = 5000");
      // Derived and rebuilt when damaged: not worth a disk flush on every tool result.
      db.run("PRAGMA synchronous = OFF");
      const version = (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
      if (version !== INDEX_VERSION) {
        db.transaction(() => {
          db.run("DROP TABLE IF EXISTS results");
          db.run(`CREATE TABLE results (
            id INTEGER PRIMARY KEY,
            tool_call_id TEXT UNIQUE,
            tool_name TEXT,
            sha256 TEXT NOT NULL,
            chars INTEGER NOT NULL,
            lines INTEGER NOT NULL,
            stored_at TEXT NOT NULL,
            version TEXT
          )`);
          db.run("CREATE INDEX results_sha256 ON results (sha256)");
          this.rebuild(db);
          db.run(`PRAGMA user_version = ${INDEX_VERSION}`);
        })();
      }
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  }

  /**
   * Fill a new index: a row for each result the record says was stored, then one, with no call,
   * for each output in the folder the record does not name (a call whose record line was lost).
   */
  private rebuild(db: Database): void {
    let events: readonly SessionEvent[] = [];
    try {
      events = this.options.events?.() ?? [];
    } catch {
      // A record that cannot be read: the folder alone.
    }
    const texts = new Map<string, string | undefined>();
    const text = (sha256: string) => {
      if (!texts.has(sha256)) texts.set(sha256, this.get(sha256));
      return texts.get(sha256);
    };
    for (const event of events) {
      if (event.type !== "tool_result") continue;
      const message = event.message as { toolCallId?: unknown; toolName?: unknown; details?: { shown?: { sha256?: unknown } } } | undefined;
      const sha256 = message?.details?.shown?.sha256;
      if (typeof sha256 !== "string" || typeof message?.toolCallId !== "string" || typeof message.toolName !== "string") continue;
      const stored = text(sha256);
      if (stored === undefined) continue;
      insert(db, { toolCallId: message.toolCallId, toolName: message.toolName, sha256, chars: stored.length, lines: lineCount(stored), storedAt: event.time, version: null });
    }
    const named = new Set((db.query("SELECT DISTINCT sha256 FROM results").all() as { sha256: string }[]).map((row) => row.sha256));
    for (const sha256 of this.storedHashes()) {
      if (named.has(sha256)) continue;
      const stored = text(sha256);
      if (stored === undefined) continue;
      const storedAt = statSync(this.pathOf(sha256)).mtime.toISOString();
      db.query("INSERT INTO results (tool_call_id, tool_name, sha256, chars, lines, stored_at, version) VALUES (NULL, NULL, ?, ?, ?, ?, NULL)").run(sha256, stored.length, lineCount(stored), storedAt);
    }
  }
}

/** One row; a call already indexed keeps its row. `version` is the Quartermaster that stored it, null when rebuilt. */
function insert(db: Database, row: StoredFrom & { sha256: string; chars: number; lines: number; storedAt: string; version?: string | null }): void {
  db.query("INSERT OR IGNORE INTO results (tool_call_id, tool_name, sha256, chars, lines, stored_at, version) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
    row.toolCallId,
    row.toolName,
    row.sha256,
    row.chars,
    row.lines,
    row.storedAt,
    row.version === undefined ? pkg.version : row.version,
  );
}
