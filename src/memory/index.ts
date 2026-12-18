import { Database } from "bun:sqlite";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { qmHome } from "../paths.ts";
import { appendedSince, type TailMark } from "../record-tail.ts";
import { sha256 } from "../requests.ts";
import { localDay, memoryFilesIn, parseMemory, projectMemoryDir, userMemoryDir, type Memory, type MemoryConflict, type MemoryFileRef, type MemoryLayer, type MemoryType } from "./files.ts";

/**
 * The memory index (ADR-0015): `<home>/index.db`, SQLite through `bun:sqlite`,
 * with FTS5 over each memory's description, tags and body, ranked with BM25.
 * It is derived: from the memory files of both layers, and from the session
 * records (Handoffs, and the recall and `memory_get` hits a memory's strength
 * is counted from). Deleting it loses nothing; `qm memory reindex` builds it afresh.
 *
 * One index serves every project: a project's memories are kept under their
 * folder and only a session in that folder finds them. It is brought up to
 * date by `refresh`, which reads only what changed (by size, modification
 * time and hash).
 */

/** Bumped when the tables change. Older indexes are migrated or rebuilt from the source files. */
const SCHEMA_VERSION = 4;

/** How far back a memory's uses count towards its strength. */
export const STRENGTH_DAYS = 90;

/** BM25 weights of the indexed columns: description, tags, body. */
const WEIGHTS = [4, 2, 1] as const;

export type MemoryKind = "memory" | "handoff";

/** An indexed memory or Handoff, as search and the system prompt's index see it. */
export type IndexedDoc = {
  kind: MemoryKind;
  id: string;
  /** The memory file, or the session record the Handoff is in. */
  path: string;
  hash: string;
  /** A memory's layer; a Handoff has none. */
  layer?: MemoryLayer;
  type?: MemoryType;
  description: string;
  pinned: boolean;
  tags: string[];
  body: string;
  expires?: string;
  supersededBy?: string;
  /** Provenance (milestone thirteen): a Handoff's are empty. */
  created?: string;
  source: string[];
  approved?: string;
  verified?: string;
  files: MemoryFileRef[];
  conflict?: MemoryConflict;
  /** How often it was recalled or read with `memory_get` in the last 90 days of session records. */
  strength: number;
};

export type Match = IndexedDoc & {
  /** BM25 relevance alone; higher is better. The recall threshold is judged on it. */
  relevance: number;
  /** BM25 relevance, nudged by strength: what matches are ordered by. Rounded to two places. */
  score: number;
};

/** A memory file whose frontmatter cannot be used: left out, and warned about. */
export type BadMemoryFile = { path: string; problem: string };

type DocRow = {
  rowid: number;
  key: string;
  kind: MemoryKind;
  scope: string;
  dir: string | null;
  record: string | null;
  id: string;
  path: string;
  hash: string;
  size: number;
  mtime: number;
  ctime: number | null;
  layer: string | null;
  type: string | null;
  description: string;
  pinned: number;
  tags: string;
  body: string;
  expires: string | null;
  superseded_by: string | null;
  problem: string | null;
  created: string | null;
  source: string | null;
  approved: string | null;
  verified: string | null;
  retired: number;
  files: string | null;
  conflict: string | null;
};

/** How a memory reached a session: listed in `{{memory}}` is not counted; recalled in a note, or read with `memory_get`. */
export type MemoryUse = { sessionId: string; time: string; how: "recall" | "get" };

/** Paths compared as Windows compares them. */
const pathKey = (path: string) => (process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path));

/** The scope of the user's memories; a project's is its memory folder, a Handoff's its session's folder. */
const USER_SCOPE = "user";

/** Words too common to search for. */
const STOP_WORDS = new Set(
  (
    "a an and are as at be but by can could did do does for from had has have how i if in into is it its me my no not of on or our " +
    "please should so that the their them then there these they this to us was we were what when where which who why will with would you your " +
    "let lets let's just also some any all get got make made use using need want like about over more most than"
  ).split(" "),
);

/**
 * An FTS5 query for free text: each distinct word of three or more letters,
 * not a stop word, quoted and joined with OR. Undefined when no word is left.
 */
export function ftsQuery(text: string): string | undefined {
  const words = new Set<string>();
  for (const word of text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []) {
    if (word.length < 3 || STOP_WORDS.has(word)) continue;
    words.add(word);
    if (words.size === 32) break;
  }
  if (words.size === 0) return undefined;
  return [...words].map((word) => `"${word}"`).join(" OR ");
}

/** The relevance a strength adds to: a memory used often ranks a little higher, never above a much better match. */
export function nudged(relevance: number, strength: number): number {
  return relevance * (1 + 0.25 * Math.log1p(strength));
}

const round = (n: number) => Math.round(n * 100) / 100;

/** Orders the project's memories before the user's. */
const projectFirst = (x: IndexedDoc, y: IndexedDoc) => (x.layer === y.layer ? 0 : x.layer === "project" ? -1 : 1);

export class MemoryIndex {
  private readonly db: Database;
  readonly home: string;

  /**
   * Open (or create) the index in `home`, the Quartermaster home by default.
   * A file that is not a database is deleted and the index made afresh: it
   * holds nothing the files and records do not.
   */
  constructor(home = qmHome()) {
    this.home = home;
    mkdirSync(home, { recursive: true });
    const file = join(home, "index.db");
    try {
      this.db = this.open(file);
    } catch (error) {
      if (!/not a database|malformed|SQLITE_NOTADB|SQLITE_CORRUPT/i.test(String((error as Error).message) + String((error as { code?: string }).code))) throw error;
      for (const suffix of ["", "-wal", "-shm"]) rmSync(file + suffix, { force: true });
      this.db = this.open(file);
    }
  }

  private open(file: string): Database {
    const db = new Database(file, { create: true });
    try {
      // Several sessions may refresh at once: wait for each other rather than fail.
      db.run("PRAGMA busy_timeout = 10000");
      db.run("PRAGMA journal_mode = WAL");
      this.ensureSchema(db);
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  }

  close(): void {
    this.db.close();
  }

  /** Make the tables when the index is of another version, or always with `afresh`. */
  private ensureSchema(db = this.db, afresh = false): void {
    const version = () => (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
    if (!afresh && version() === SCHEMA_VERSION) return;
    db.transaction(() => {
      // Checked again under the write lock: another session may have just made them.
      if (!afresh && version() === SCHEMA_VERSION) return;
      // Keep existing Handoffs and usage counts. A null change time forces
      // a one-time content check when a memory folder is next opened; a record
      // with no offset yet (version 3) is read once more from its start.
      const old = version();
      if (!afresh && (old === 2 || old === 3)) {
        if (old === 2) db.run("ALTER TABLE docs ADD COLUMN ctime REAL");
        const has = new Set((db.query("PRAGMA table_info(records)").all() as { name: string }[]).map((column) => column.name));
        for (const column of RECORD_TAIL_COLUMNS) if (!has.has(column.split(" ")[0]!)) db.run(`ALTER TABLE records ADD COLUMN ${column}`);
        db.run(`PRAGMA user_version = ${SCHEMA_VERSION}`);
        return;
      }
      for (const table of ["fts", "docs", "records", "hits"]) db.run(`DROP TABLE IF EXISTS ${table}`);
      db.run(`CREATE TABLE docs (
        rowid INTEGER PRIMARY KEY,
        key TEXT NOT NULL UNIQUE,
        kind TEXT NOT NULL,
        scope TEXT NOT NULL,
        dir TEXT,
        record TEXT,
        id TEXT NOT NULL,
        path TEXT NOT NULL,
        hash TEXT NOT NULL,
        size INTEGER NOT NULL,
        mtime REAL NOT NULL,
        ctime REAL,
        layer TEXT,
        type TEXT,
        description TEXT NOT NULL,
        pinned INTEGER NOT NULL,
        tags TEXT NOT NULL,
        body TEXT NOT NULL,
        expires TEXT,
        superseded_by TEXT,
        problem TEXT,
        created TEXT,
        source TEXT,
        approved TEXT,
        verified TEXT,
        retired INTEGER NOT NULL DEFAULT 0,
        files TEXT,
        conflict TEXT
      )`);
      db.run("CREATE INDEX docs_dir ON docs(dir)");
      db.run("CREATE INDEX docs_record ON docs(record)");
      db.run("CREATE VIRTUAL TABLE fts USING fts5(description, tags, body, tokenize = 'porter unicode61')");
      db.run(`CREATE TABLE records (path TEXT PRIMARY KEY, size INTEGER NOT NULL, mtime REAL NOT NULL, ${RECORD_TAIL_COLUMNS.join(", ")})`);
      db.run("CREATE TABLE hits (record TEXT NOT NULL, id TEXT NOT NULL, time TEXT NOT NULL, how TEXT NOT NULL)");
      db.run("CREATE INDEX hits_record ON hits(record)");
      db.run(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    }).immediate();
  }

  /** Throw the index away and build it again from the files and records, for a session in `cwd`. */
  rebuild(cwd: string): { notices: string[]; memories: number; handoffs: number } {
    this.ensureSchema(this.db, true);
    const { notices } = this.refresh(cwd);
    // What a session in `cwd` can find: live memories, and Handoffs of sessions in that folder.
    const handoffs = (this.db.query("SELECT count(*) AS n FROM docs WHERE kind = 'handoff' AND scope = ?").get(pathKey(cwd)) as { n: number }).n;
    return { notices, memories: this.listed(cwd).length, handoffs };
  }

  /**
   * Bring the index up to date for a session in `cwd`: the user's memory
   * folder, the project's, and unless filesOnly, every session record. checkId
   * forces a byte check of the requested memory. verifyFiles also checks all
   * potential incoming conflicts and propagates I/O failures. Returns a notice for each
   * memory file left out for bad frontmatter.
   */
  refresh(cwd: string, options: { filesOnly?: boolean; checkId?: string; verifyFiles?: boolean } = {}): { notices: string[] } {
    const dirs: [string, MemoryLayer][] = [
      [userMemoryDir(this.home), "user"],
      [projectMemoryDir(cwd), "project"],
    ];
    // A session in the folder that holds the home reads the user's folder once, as the user's.
    if (pathKey(dirs[0]![0]) === pathKey(dirs[1]![0])) dirs.pop();
    // An explicit lookup sees direct edits without re-reading active transcripts
    // or changing session strengths between calls. What the records appended is
    // read before the write lock is taken, so other sessions do not wait on it.
    const tails = options.filesOnly ? undefined : this.readRecordTails();
    // IMMEDIATE: a session that reads and then writes waits for another one writing, instead of failing at once.
    this.db.transaction(() => {
      for (const [dir, layer] of dirs) this.refreshDir(dir, layer, options.checkId, options.verifyFiles);
      if (tails) this.applyRecordTails(tails);
    }).immediate();
    const bad: BadMemoryFile[] = [];
    for (const [dir] of dirs) {
      const rows = this.db.query("SELECT path, problem FROM docs WHERE dir = ? AND problem IS NOT NULL ORDER BY path").all(pathKey(dir)) as BadMemoryFile[];
      bad.push(...rows);
    }
    return { notices: bad.map(({ path, problem }) => `warning: the memory file ${path} ${problem}; it was left out.`) };
  }

  private refreshDir(dir: string, layer: MemoryLayer, checkId?: string, verifyFiles = false): void {
    const dirKey = pathKey(dir);
    const scope = layer === "user" ? USER_SCOPE : dirKey;
    type Known = Pick<DocRow, "rowid" | "path" | "id" | "size" | "mtime" | "ctime" | "hash">;
    const rows = this.db.query("SELECT rowid, path, id, size, mtime, ctime, hash FROM docs WHERE dir = ?").all(dirKey) as Known[];
    const known = new Map(rows.map((row) => [pathKey(row.path), row]));
    for (const file of memoryFilesIn(dir, verifyFiles)) {
      // By the path as Windows compares it: a session may name the same folder in other letter case.
      const row = known.get(pathKey(file.path));
      known.delete(pathKey(file.path));
      const unchanged = row && row.size === file.size && row.mtime === file.mtimeMs && row.ctime === file.ctimeMs;
      if (!verifyFiles && unchanged && row.id !== checkId) continue;
      let text: string;
      try {
        text = readFileSync(file.path, "utf8");
      } catch (error) {
        if (verifyFiles) throw error;
        if (row) this.remove(row.rowid);
        continue;
      }
      if (row && row.hash === sha256(text)) {
        if (unchanged) continue;
        this.db.query("UPDATE docs SET size = ?, mtime = ?, ctime = ? WHERE rowid = ?").run(file.size, file.mtimeMs, file.ctimeMs, row.rowid);
        continue;
      }
      if (row) this.remove(row.rowid);
      const parsed = parseMemory(text, { path: file.path, layer });
      if ("problem" in parsed) {
        this.insertProblem(file.path, dirKey, scope, sha256(text), file.size, file.mtimeMs, file.ctimeMs, parsed.problem);
      } else {
        this.insertMemory(parsed.memory, dirKey, scope, file.size, file.mtimeMs, file.ctimeMs);
      }
    }
    // Files no longer there.
    for (const row of known.values()) this.remove(row.rowid);
  }

  private remove(rowid: number): void {
    this.db.query("DELETE FROM fts WHERE rowid = ?").run(rowid);
    this.db.query("DELETE FROM docs WHERE rowid = ?").run(rowid);
  }

  private insertProblem(path: string, dir: string, scope: string, hash: string, size: number, mtime: number, ctime: number, problem: string): void {
    this.db
      .query(
        `INSERT INTO docs (key, kind, scope, dir, id, path, hash, size, mtime, ctime, description, pinned, tags, body, problem)
         VALUES (?, 'memory', ?, ?, ?, ?, ?, ?, ?, ?, '', 0, '[]', '', ?)`,
      )
      .run(`file:${pathKey(path)}`, scope, dir, basename(path).replace(/\.md$/i, ""), path, hash, size, mtime, ctime, problem);
  }

  private insertMemory(memory: Memory, dir: string, scope: string, size: number, mtime: number, ctime: number): void {
    const { lastInsertRowid } = this.db
      .query(
        `INSERT INTO docs (key, kind, scope, dir, id, path, hash, size, mtime, ctime, layer, type, description, pinned, tags, body, expires, superseded_by,
           created, source, approved, verified, retired, files, conflict)
         VALUES (?, 'memory', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        `file:${pathKey(memory.path)}`,
        scope,
        dir,
        memory.id,
        memory.path,
        memory.hash,
        size,
        mtime,
        ctime,
        memory.layer,
        memory.type,
        memory.description,
        memory.pinned ? 1 : 0,
        JSON.stringify(memory.tags),
        memory.body,
        memory.expires ?? null,
        memory.supersededBy ?? null,
        memory.created ?? null,
        JSON.stringify(memory.source),
        memory.approved ?? null,
        memory.verified ?? null,
        memory.retired ? 1 : 0,
        JSON.stringify(memory.files),
        memory.conflict ? JSON.stringify(memory.conflict) : null,
      );
    // A superseded or retired memory stays on disk and in this table, so its file is not read again, but out of the search.
    if (!memory.supersededBy && !memory.retired) {
      this.db.query("INSERT INTO fts (rowid, description, tags, body) VALUES (?, ?, ?, ?)").run(lastInsertRowid, memory.description, memory.tags.join(" "), memory.body);
    }
  }

  /**
   * What the session records appended since the last refresh, read outside
   * the write lock: their Handoffs (indexed as kind `handoff`) and their
   * memory hits (recall notes and `memory_get` calls), from which strength is
   * counted. Records are append-only, so only the whole lines after each
   * record's offset are read; a record that is not the one indexed (shorter,
   * or with another first line) is read again from its start.
   */
  private readRecordTails(): RecordTails {
    const dir = join(this.home, "sessions");
    let names: string[] = [];
    try {
      names = readdirSync(dir).filter((name) => name.endsWith(".jsonl"));
    } catch {
      // No sessions yet.
    }
    const known = this.recordRows();
    const tails: RecordTail[] = [];
    const paths = names.map((name) => join(dir, name));
    for (const path of paths) {
      let stats;
      try {
        stats = statSync(path);
      } catch {
        continue;
      }
      const row = known.get(path);
      if (row && row.size === stats.size && row.mtime === stats.mtimeMs) continue;
      const tail = readTail(path, stats.size, stats.mtimeMs, row);
      if (tail) tails.push(tail);
    }
    return { paths: new Set(paths), tails };
  }

  private recordRows(): Map<string, RecordRow> {
    return new Map((this.db.query("SELECT * FROM records").all() as RecordRow[]).map((row) => [row.path, row]));
  }

  /** Write what `readRecordTails` read, under the write lock. A record another session indexed meanwhile is taken as it now stands. */
  private applyRecordTails({ paths, tails }: RecordTails): void {
    const known = this.recordRows();
    for (let tail of tails) {
      const row = known.get(tail.path);
      known.delete(tail.path);
      if (row && row.size === tail.size && row.mtime === tail.mtime) continue;
      if (!sameRow(row, tail.base)) {
        // Another session indexed it since it was read: read on from where that one got to.
        const again = readTail(tail.path, tail.size, tail.mtime, row);
        if (!again) continue;
        tail = again;
      }
      if (tail.reset) this.forgetRecord(tail.path);
      for (const hit of tail.hits) this.addHit(tail.path, hit.id, hit.time, hit.how);
      if (tail.handoff) this.indexHandoff(tail.path, tail.state, tail.handoff);
      this.db
        .query("INSERT OR REPLACE INTO records (path, size, mtime, offset, head, session_id, cwd, gets) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .run(tail.path, tail.size, tail.mtime, tail.mark.offset, tail.mark.head, tail.state.sessionId, tail.state.cwd ?? null, JSON.stringify([...tail.state.gets]));
    }
    for (const gone of known.keys()) {
      if (paths.has(gone)) continue;
      this.forgetRecord(gone);
      this.db.query("DELETE FROM records WHERE path = ?").run(gone);
    }
  }

  private forgetRecord(path: string): void {
    this.db.query("DELETE FROM hits WHERE record = ?").run(path);
    this.forgetHandoff(path);
  }

  private forgetHandoff(path: string): void {
    for (const { rowid } of this.db.query("SELECT rowid FROM docs WHERE record = ?").all(path) as { rowid: number }[]) this.remove(rowid);
  }

  /** A record's latest Handoff, in place of the one indexed before. */
  private indexHandoff(path: string, state: RecordState, last: { text: string; time: string }): void {
    if (state.cwd === undefined) return;
    this.forgetHandoff(path);
    const { sessionId } = state;
    const description = `Handoff of session ${sessionId} (${last.time.slice(0, 10)}): ${firstLine(last.text)}`;
    const { lastInsertRowid } = this.db
      .query(
        `INSERT INTO docs (key, kind, scope, record, id, path, hash, size, mtime, description, pinned, tags, body)
         VALUES (?, 'handoff', ?, ?, ?, ?, ?, 0, 0, ?, 0, '[]', ?)`,
      )
      .run(`handoff:${sessionId}`, pathKey(state.cwd), path, `handoff-${sessionId}`, path, sha256(last.text), description, last.text);
    this.db.query("INSERT INTO fts (rowid, description, tags, body) VALUES (?, ?, '', ?)").run(lastInsertRowid, description, last.text);
  }

  private addHit(record: string, id: string, time: string, how: MemoryUse["how"]): void {
    this.db.query("INSERT INTO hits (record, id, time, how) VALUES (?, ?, ?, ?)").run(record, id, time, how);
  }

  /**
   * Which sessions each memory reached, and how (recalled, or read with
   * `memory_get`), oldest first: recorded in the session records, read from
   * them as strength is. By memory id, of either layer.
   */
  uses(): Map<string, MemoryUse[]> {
    const rows = this.db.query("SELECT record, id, time, how FROM hits ORDER BY time, record").all() as { record: string; id: string; time: string; how: MemoryUse["how"] }[];
    const uses = new Map<string, MemoryUse[]>();
    for (const row of rows) {
      const list = uses.get(row.id) ?? [];
      list.push({ sessionId: basename(row.record, ".jsonl"), time: row.time, how: row.how });
      uses.set(row.id, list);
    }
    return uses;
  }

  /** Each memory's strength: its recall and `memory_get` hits in the last `days` days (90 by default; the retrospective asks for 60). */
  strengths(now = new Date(), days = STRENGTH_DAYS): Map<string, number> {
    const since = new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString();
    const rows = this.db.query("SELECT id, count(*) AS n FROM hits WHERE time >= ? GROUP BY id").all(since) as { id: string; n: number }[];
    return new Map(rows.map((row) => [row.id, row.n]));
  }

  private scopes(cwd: string, kind: MemoryKind): [string, string] {
    return kind === "memory" ? [USER_SCOPE, pathKey(projectMemoryDir(cwd))] : [pathKey(cwd), pathKey(cwd)];
  }

  private toDoc(row: DocRow, strengths: Map<string, number>): IndexedDoc {
    return {
      kind: row.kind,
      id: row.id,
      path: row.path,
      hash: row.hash,
      ...(row.layer ? { layer: row.layer as MemoryLayer } : {}),
      ...(row.type ? { type: row.type as MemoryType } : {}),
      description: row.description,
      pinned: row.pinned === 1,
      tags: JSON.parse(row.tags),
      body: row.body,
      ...(row.expires ? { expires: row.expires } : {}),
      ...(row.superseded_by ? { supersededBy: row.superseded_by } : {}),
      ...(row.created ? { created: row.created } : {}),
      source: row.source ? JSON.parse(row.source) : [],
      ...(row.approved ? { approved: row.approved } : {}),
      ...(row.verified ? { verified: row.verified } : {}),
      files: row.files ? JSON.parse(row.files) : [],
      ...(row.conflict ? { conflict: JSON.parse(row.conflict) } : {}),
      strength: strengths.get(row.id) ?? 0,
    };
  }

  /**
   * The best matches for `text` among what a session in `cwd` may see, best
   * first: memories (the user's and the project's; not superseded, not
   * expired) or Handoffs of sessions in the same folder.
   */
  search(text: string, options: { cwd: string; kind?: MemoryKind; limit?: number; now?: Date }): Match[] {
    const query = ftsQuery(text);
    if (!query) return [];
    const kind = options.kind ?? "memory";
    const now = options.now ?? new Date();
    const [scopeA, scopeB] = this.scopes(options.cwd, kind);
    const rows = this.db
      .query(
        `SELECT docs.*, bm25(fts, ${WEIGHTS.join(", ")}) AS rank FROM fts JOIN docs ON docs.rowid = fts.rowid
         WHERE fts MATCH ? AND docs.kind = ? AND docs.scope IN (?, ?) AND docs.problem IS NULL AND docs.superseded_by IS NULL AND docs.retired = 0
           AND (docs.expires IS NULL OR docs.expires >= ?)
         ORDER BY rank LIMIT 100`,
      )
      .all(query, kind, scopeA, scopeB, localDay(now)) as (DocRow & { rank: number })[];
    const strengths = this.strengths(now);
    return rows
      .map((row) => {
        const doc = this.toDoc(row, strengths);
        return { ...doc, relevance: -row.rank, score: round(nudged(-row.rank, doc.strength)) };
      })
      .sort((x, y) => y.score - x.score || projectFirst(x, y) || x.id.localeCompare(y.id))
      .slice(0, options.limit ?? 10);
  }

  /**
   * The memories a session in `cwd` starts knowing of, in the order the
   * system prompt lists them: the project's first, then the strongest, then
   * by id. Superseded, expired and unreadable files are left out.
   */
  listed(cwd: string, now = new Date()): IndexedDoc[] {
    const [user, project] = this.scopes(cwd, "memory");
    const rows = this.db
      .query(
        `SELECT * FROM docs WHERE kind = 'memory' AND scope IN (?, ?) AND problem IS NULL AND superseded_by IS NULL AND retired = 0
           AND (expires IS NULL OR expires >= ?)`,
      )
      .all(user, project, localDay(now)) as DocRow[];
    const strengths = this.strengths(now);
    return rows
      .map((row) => this.toDoc(row, strengths))
      .sort((x, y) => projectFirst(x, y) || y.strength - x.strength || x.id.localeCompare(y.id));
  }

  /** Include incoming conflicts even when their sources did not match this query.
   * Fetch only conflict metadata, never the unrelated bodies or referenced files. */
  conflictSources(cwd: string, now: Date): { id: string; path: string; conflict: MemoryConflict }[] {
    const [user, project] = this.scopes(cwd, "memory");
    const rows = this.db.query(
      `SELECT id, path, conflict FROM docs WHERE kind = 'memory' AND scope IN (?, ?) AND conflict IS NOT NULL
       AND problem IS NULL AND superseded_by IS NULL AND retired = 0 AND (expires IS NULL OR expires >= ?)`,
    ).all(user, project, localDay(now)) as { id: string; path: string; conflict: string }[];
    return rows.map(({ id, path, conflict }) => ({ id, path, conflict: JSON.parse(conflict) }));
  }

  /** Whether a session in `cwd` has any Handoff to find: one of an earlier session in the same folder. */
  hasHandoffs(cwd: string): boolean {
    const [scope] = this.scopes(cwd, "handoff");
    return this.db.query(`SELECT 1 FROM docs WHERE kind = 'handoff' AND scope = ? AND problem IS NULL LIMIT 1`).get(scope) != null;
  }

  /**
   * A memory or Handoff by id, as a session in `cwd` may read it: the
   * project's memory first, then the user's, then a Handoff. A superseded or
   * expired memory is returned as `gone`, with what replaced it.
   */
  get(id: string, cwd: string, now = new Date()): { doc: IndexedDoc } | { gone: IndexedDoc; why: "superseded" | "expired" | "retired" } | undefined {
    const [user, project] = this.scopes(cwd, "memory");
    const handoffScope = pathKey(cwd);
    const rows = this.db
      .query(
        `SELECT * FROM docs WHERE id = ? AND problem IS NULL AND ((kind = 'memory' AND scope IN (?, ?)) OR (kind = 'handoff' AND scope = ?))
         ORDER BY CASE WHEN scope = ? THEN 0 WHEN kind = 'memory' THEN 1 ELSE 2 END`,
      )
      .all(id, user, project, handoffScope, project) as DocRow[];
    const row = rows[0];
    if (!row) return undefined;
    const doc = this.toDoc(row, this.strengths(now));
    // Retired stays on disk and in this table: found, so the model is told why it is not recalled.
    if (row.retired) return { gone: doc, why: "retired" };
    if (doc.supersededBy) return { gone: doc, why: "superseded" };
    if (doc.expires && doc.expires < localDay(now)) return { gone: doc, why: "expired" };
    return { doc };
  }
}

/** The columns that say how far each session record has been read, and what a later line needs from earlier ones. */
const RECORD_TAIL_COLUMNS = ["offset INTEGER", "head TEXT", "session_id TEXT", "cwd TEXT", "gets TEXT"];

type RecordRow = { path: string; size: number; mtime: number; offset: number | null; head: string | null; session_id: string | null; cwd: string | null; gets: string | null };

/** What a record's later lines need from its earlier ones: its session and folder, and the `memory_get` calls still without a result. */
type RecordState = { sessionId: string; cwd?: string; gets: Map<string, { id: string; time: string }> };

/** What a record appended since it was last indexed, and the row it was read from (`base`). */
type RecordTail = {
  path: string;
  size: number;
  mtime: number;
  base: Pick<RecordRow, "size" | "mtime" | "offset"> | undefined;
  reset: boolean;
  mark: TailMark;
  state: RecordState;
  hits: { id: string; time: string; how: MemoryUse["how"] }[];
  handoff?: { text: string; time: string };
};
type RecordTails = { paths: Set<string>; tails: RecordTail[] };

const sameRow = (row: RecordRow | undefined, base: RecordTail["base"]) =>
  row === undefined ? base === undefined : base !== undefined && row.size === base.size && row.mtime === base.mtime && row.offset === base.offset;

/** Read what a record appended since `row` (all of it for a record not indexed, or indexed before offsets were kept). */
function readTail(path: string, size: number, mtime: number, row: RecordRow | undefined): RecordTail | undefined {
  const mark = row?.offset != null && row.head != null ? { offset: row.offset, head: row.head } : undefined;
  let read;
  try {
    read = appendedSince(path, mark, size);
  } catch {
    return undefined;
  }
  let gets: RecordState["gets"] = new Map();
  if (!read.reset && row?.gets) {
    try {
      gets = new Map(JSON.parse(row.gets));
    } catch { /* a call's result then counts no hit */ }
  }
  const state: RecordState = read.reset || !row?.session_id
    ? { sessionId: basename(path, ".jsonl"), gets }
    : { sessionId: row.session_id, ...(row.cwd !== null ? { cwd: row.cwd } : {}), gets };
  const { hits, handoff } = scanRecordLines(read.text, state);
  return { path, size, mtime, base: row ? { size: row.size, mtime: row.mtime, offset: row.offset } : undefined, reset: read.reset, mark: read.mark, state, hits, ...(handoff ? { handoff } : {}) };
}

/**
 * A record's lines: its memory hits, its latest Handoff, and what later lines
 * need (`state`, updated in place). Only the lines that can matter are parsed:
 * a record holds every request, and most lines are those.
 */
function scanRecordLines(text: string, state: RecordState): { hits: RecordTail["hits"]; handoff?: { text: string; time: string } } {
  const hits: RecordTail["hits"] = [];
  let handoff: { text: string; time: string } | undefined;
  for (const line of text.split("\n")) {
    const start = line.startsWith('{"seq":') && line.includes('"type":"session_start"');
    const isHandoff = line.includes('"type":"handoff"');
    const recall = line.includes('"type":"user_message"') && line.includes('"by":"memory"');
    const get = line.includes('"type":"tool_call"') && line.includes('"name":"memory_get"');
    const got = line.includes('"type":"tool_result"') && line.includes('"toolName":"memory_get"');
    if (!start && !isHandoff && !recall && !get && !got) continue;
    let event: Record<string, any>;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    const time = typeof event.time === "string" ? event.time : "";
    if (event.type === "session_start") {
      if (typeof event.sessionId === "string") state.sessionId = event.sessionId;
      if (typeof event.cwd === "string") state.cwd = event.cwd;
    } else if (event.type === "handoff" && typeof event.text === "string") {
      // A session hands off once; a continued one may again, and its latest Handoff is the one kept.
      handoff = { text: event.text, time };
    } else if (event.type === "user_message" && event.by === "memory" && Array.isArray(event.memories)) {
      for (const memory of event.memories) if (typeof memory?.id === "string") hits.push({ id: memory.id, time, how: "recall" });
    } else if (event.type === "tool_call" && event.name === "memory_get" && typeof event.arguments?.id === "string") {
      // A `memory_get` counts once its result says it read the memory: by call id, until then.
      state.gets.set(String(event.toolCallId), { id: event.arguments.id, time });
    } else if (event.type === "tool_result" && event.message?.toolName === "memory_get" && event.message.isError === false) {
      const call = state.gets.get(String(event.message.toolCallId));
      if (call) {
        hits.push({ id: call.id, time: call.time, how: "get" });
        state.gets.delete(String(event.message.toolCallId));
      }
    }
  }
  return { hits, ...(handoff ? { handoff } : {}) };
}

function firstLine(text: string): string {
  const line = text
    .split("\n")
    .map((l) => l.replace(/^#+\s*/, "").trim())
    .find((l) => l.length > 0 && !/^goal:?$/i.test(l));
  return (line ?? "").slice(0, 120);
}
