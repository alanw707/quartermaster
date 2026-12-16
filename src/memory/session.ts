import { readFileSync } from "node:fs";
import { sha256 } from "../requests.ts";
import type { SessionEvent } from "../record.ts";
import { qmHome } from "../paths.ts";
import { MemoryIndex, type IndexedDoc, type Match, type MemoryKind } from "./index.ts";
import { integrityIssues } from "./integrity.ts";
import { hashFiles, marksOf, memoryFlags, staleReasons, type MemoryFlags } from "./provenance.ts";

/**
 * What a session knows of memory (ADR-0015), every piece recorded:
 *
 *   1. at start, `{{memory}}` in the system prompt: pinned entries by default, or the requested index
 *      (4 KB at most) and the bodies of pinned ones (1 KB at most), their
 *      paths and hashes in `session_start.memory`;
 *   2. before each developer message, a Memory Recall note: the best unseen
 *      matches above a threshold, appended as a `user_message` with
 *      `by: "memory"`;
 *   3. the tools `memory_search` and `memory_get` (tools/memory.ts).
 *
 * Each memory is marked, in both, with what the developer should know before
 * relying on it (milestone thirteen): "unapproved", "may be stale" and "in
 * conflict", recorded with it as `marks`.
 *
 * A memory is "seen" once the session has had it: its body pinned at start,
 * recalled, or fetched with `memory_get`. A seen memory is not recalled again.
 */

/** The most bytes of index lines `{{memory}}` holds. */
export const INDEX_CAP = 4096;
/** The most bytes of pinned bodies `{{memory}}` holds. */
export const PINNED_CAP = 1024;
/** The least score a match needs to be recalled. A match on a common word or two scores below it. */
export const RECALL_THRESHOLD = 1;

/** A memory as the record names it; `marks` when it was marked (unapproved, may be stale, in conflict). */
export type MemoryRef = { id: string; path: string; hash: string; marks?: string[] };

/** Flags by memory path, as `memoryFlags` gives them. */
export type FlagsByPath = ReadonlyMap<string, MemoryFlags>;

/** What `session_start.memory` records: the memories listed in `{{memory}}`, and those whose bodies were pinned there. */
export type StartMemory = { index: MemoryRef[]; pinned: MemoryRef[] };

const ref = ({ id, path, hash }: IndexedDoc, flags?: FlagsByPath): MemoryRef => {
  const marks = marksOf(flags?.get(path));
  return marks.length > 0 ? { id, path, hash, marks } : { id, path, hash };
};
const marked = (doc: IndexedDoc, flags?: FlagsByPath, before = "") => {
  const marks = marksOf(flags?.get(doc.path));
  return marks.length > 0 ? ` (${before}${marks.join("; ")})` : before ? ` (${before.replace(/; $/, "")})` : "";
};

/** The line `{{memory}}` adds when any memory listed is marked. */
export const MARKS_NOTE =
  'Verify marked memories before use: unapproved, may be stale (over 30 days or changed files), or in conflict.';

/** Each memory's flags, worked out now: the files they are about are hashed. */
export function flagsOf(docs: readonly IndexedDoc[], now = new Date(), sources?: ReturnType<MemoryIndex["conflictSources"]>): Map<string, MemoryFlags> {
  const memories = docs.filter((doc): doc is IndexedDoc & { layer: "user" | "project" } => doc.kind === "memory" && !!doc.layer);
  return memoryFlags(memories, hashFiles(memories), now, sources);
}
const bytes = (text: string) => Buffer.byteLength(text, "utf8");

/** The text `{{memory}}` stands for, from the memories in the order they are listed, and what of them it holds. */
export function memoryPromptText(docs: readonly IndexedDoc[], flags?: FlagsByPath): { text: string; recorded: StartMemory } {
  if (docs.length === 0) return { text: "", recorded: { index: [], pinned: [] } };
  const lines: string[] = [];
  const index: MemoryRef[] = [];
  let used = 0;
  for (const doc of docs) {
    const line = `- ${doc.id} [${doc.type}] ${doc.description}${marked(doc, flags)}`;
    const size = bytes(line) + 1;
    if (used + size > INDEX_CAP) break;
    used += size;
    lines.push(line);
    index.push(ref(doc, flags));
  }
  const left = docs.length - lines.length;
  if (left > 0) lines.push(`- (${left} more not listed: find them with memory_search)`);

  const bodies: string[] = [];
  const pinned: MemoryRef[] = [];
  used = 0;
  for (const doc of docs) {
    if (!doc.pinned || !index.some((listed) => listed.id === doc.id && listed.path === doc.path) || !doc.body) continue;
    const block = `${doc.id}:\n${doc.body}`;
    const size = bytes(block) + 2;
    // One that does not fit is left out whole; a smaller one after it may still fit.
    if (used + size > PINNED_CAP) continue;
    used += size;
    bodies.push(block);
    pinned.push(ref(doc, flags));
  }

  const note = index.some((listed) => listed.marks) ? `\n${MARKS_NOTE}` : "";
  let text = `Earlier sessions: memory_search finds memories; memory_get reads one by ID.${note}\n${lines.join("\n")}`;
  if (bodies.length > 0) text += `\n\nPinned memories:\n\n${bodies.join("\n\n")}`;
  return { text, recorded: { index, pinned } };
}

/** A recall note: the text of the `user_message` and the memories it names. */
export type Recall = { text: string; memories: MemoryRef[] };

/** The text of a recall note: id, description and score of each match, best first. */
export function recallText(matches: readonly Match[], flags?: FlagsByPath): string {
  const lines = matches.map((m) => `- ${m.id}: ${m.description}${marked(m, flags, `score ${m.score.toFixed(2)}; `)}`);
  return `Memories that may bear on the next message (read one whole with memory_get):\n${lines.join("\n")}`;
}

// Compare the bytes of a selected note even if the file metadata is unchanged.
function stillCurrent(match: IndexedDoc): boolean {
  try {
    return sha256(readFileSync(match.path, "utf8")) === match.hash;
  } catch {
    return false;
  }
}

export type SessionMemoryOptions = {
  disabled?: boolean;
  cwd: string;
  /** The Quartermaster home holding the memory folder, the sessions and the index. Defaults to `qmHome()`. */
  home?: string;
  /** `memory.recall` and `memory.recallCount`. */
  integrity?: boolean;
  recall: boolean;
  recallCount: number;
  /** A continued session's record: what it has seen is read from it. */
  earlier?: readonly SessionEvent[];
};

/**
 * One session's memory. Opens the index and brings it up to date when made
 * (session start); a failure to open it leaves memory out of the session,
 * with a notice, rather than stop it. The index is opened for each use and
 * closed again, so no session holds `index.db` open between uses (Windows
 * could then neither replace nor remove it).
 */
export class SessionMemory {
  private readonly home: string;
  private readonly usable: boolean;
  private readonly cwd: string;
  private readonly seen = new Set<string>();
  /** Warning lines (unreadable memory files, an index that could not be opened), for a client to show once. */
  readonly notices: string[] = [];

  private readonly integrity: boolean;
  private readonly recallEnabled: boolean;
  private readonly recallCount: number;

  constructor(options: SessionMemoryOptions) {
    // `earlier` is scanned once to reconstruct seen memory IDs. Do not retain the
    // full session record: restored records can be hundreds of megabytes.
    this.integrity = options.integrity === true;
    this.recallEnabled = options.recall;
    this.recallCount = options.recallCount;
    this.cwd = options.cwd;
    this.home = options.home ?? qmHome();
    if (options.disabled) { this.usable = false; return; }
    try {
      this.notices.push(...this.withIndex((index) => index.refresh(this.cwd, { verifyFiles: this.integrity })).notices);
      this.usable = true;
    } catch (error) {
      this.usable = false;
      this.notices.push(`warning: the memory index could not be used, so this session has no memory: ${(error as Error).message}`);
    }
    if (options.earlier) for (const id of seenIn(options.earlier)) this.seen.add(id);
  }

  private withIndex<T>(use: (index: MemoryIndex) => T): T {
    const index = new MemoryIndex(this.home);
    try {
      return use(index);
    } finally {
      index.close();
    }
  }

  private available(): void {
    if (!this.usable) throw new Error("Memory is not available in this session: its index could not be opened.");
  }

  /** Select startup memory without marking anything seen; the system prompt may omit it. */
  selectStartup(now?: Date, pinsOnly = false): { text: string; recorded: StartMemory } {
    if (!this.usable) return memoryPromptText([]);
    return this.withIndex(index => {
      const docs = index.listed(this.cwd, now);
      const candidates = pinsOnly ? docs.filter(doc => doc.pinned) : docs;
      if (this.integrity) return memoryPromptText(this.trusted(candidates, index, now));
      return memoryPromptText(candidates, this.flags(docs, now));
    });
  }

  private trusted<T extends IndexedDoc>(docs: T[], index: MemoryIndex, now = new Date(), limit = Infinity): T[] {
    if (!docs.length) return [];
    const accepted: T[] = [];
    // Reject unreviewed notes before doing any I/O on the files they name.
    const sources = index.conflictSources(this.cwd, now);
    const memories = docs.filter((doc): doc is T & { layer: "user" | "project" } => doc.kind === "memory" && !!doc.layer);
    const flags = memoryFlags(memories, new Map(), now, sources);
    for (const doc of memories) {
      if (integrityIssues(doc, flags.get(doc.path), now, this.home).length || !stillCurrent(doc)) continue;
      if (doc.files.length && staleReasons(doc, hashFiles([doc]), now).length) continue;
      accepted.push(doc);
      if (accepted.length === limit) break;
    }
    return accepted;
  }

  private warnings(doc: IndexedDoc, flags: MemoryFlags | undefined, now: Date): string[] {
    return this.integrity ? integrityIssues(doc, flags, now, this.home) : marksOf(flags);
  }

  /** Only bodies included in the recorded system prompt count as seen at startup. */
  commitStartup(memory: StartMemory): void {
    for (const pinned of memory.pinned) this.seen.add(pinned.id);
  }

  /**
   * Whether there is anything for the memory tools to find at start: a memory
   * this session may see, or a Handoff of a session in this folder. Without
   * either, a new session is sent no memory tools (ADR-0016).
   */
  exists(now?: Date): boolean {
    if (!this.usable) return false;
    return this.withIndex((index) => index.listed(this.cwd, now).length > 0 || index.hasHandoffs(this.cwd));
  }

  /**
   * The recall note for a developer message, or undefined when recall is off
   * or nothing unseen scores at or above the threshold. The memories it names count as seen.
   */
  recall(text: string, now?: Date): Recall | undefined {
    if (!this.usable || !this.recallEnabled || this.recallCount < 1) return undefined;
    return this.withIndex((index) => {
      if (this.integrity) index.refresh(this.cwd, { filesOnly: true, verifyFiles: true });
      const candidates = index.search(text, { cwd: this.cwd, kind: "memory", limit: this.integrity ? 100 : 50, now })
        .filter((match) => match.relevance >= RECALL_THRESHOLD && !this.seen.has(match.id));
      if (!candidates.length) return undefined;
      // Apply policy before the result limit: a strong but rejected note must not
      // displace a lower-ranked verified one. Keep default-mode work bounded.
      const matches = this.integrity ? this.trusted(candidates, index, now, this.recallCount) : candidates.slice(0, this.recallCount).filter(stillCurrent);
      const flags = this.integrity ? undefined : this.flags(matches, now, index);
      if (!matches.length) return undefined;
      for (const match of matches) this.seen.add(match.id);
      return { text: recallText(matches, flags), memories: matches.map((match) => ref(match, flags)) };
    });
  }

  /** The flags of what is listed or recalled; none when they cannot be worked out, which must not stop the session. */
  private flags(docs: readonly IndexedDoc[], now = new Date(), index?: MemoryIndex): FlagsByPath | undefined {
    try {
      return flagsOf(docs, now, index?.conflictSources(this.cwd, now));
    } catch {
      return undefined;
    }
  }

  /** `memory_search`: the best matches, compact. */
  search(query: string, kind: MemoryKind = "memory"): (Match & { marks?: string[] })[] {
    this.available();
    return this.withIndex((index) => {
      if (kind === "memory") index.refresh(this.cwd, { filesOnly: true });
      const now = new Date();
      const matches = index.search(query, { cwd: this.cwd, kind, limit: 10, now });
      if (kind === "handoff" || !matches.length) return matches;
      const flags = this.flags(matches, now, index);
      return matches.map(match => {
        const marks = this.warnings(match, flags?.get(match.path), now);
        return marks.length ? { ...match, marks } : match;
      });
    });
  }

  /** `memory_get`: verify the requested file's bytes even when its length and timestamp match. */
  get(id: string): (ReturnType<MemoryIndex["get"]> & { marks?: string[] }) | undefined {
    this.available();
    return this.withIndex((index) => {
      index.refresh(this.cwd, { filesOnly: true, checkId: id });
      const now = new Date();
      const found = index.get(id, this.cwd, now);
      if (!found || "gone" in found || found.doc.kind === "handoff") return found;
      const flags = this.flags([found.doc], now, index);
      const marks = this.warnings(found.doc, flags?.get(found.doc.path), now);
      this.seen.add(found.doc.id);
      return marks.length ? { ...found, marks } : found;
    });
  }
}

/** The memories a record shows its session has seen: pinned at start, recalled, or fetched. */
export function seenIn(events: readonly SessionEvent[]): string[] {
  const seen: string[] = [];
  // A `memory_get` counts once its result says it read the memory.
  const gets = new Map<unknown, string>();
  for (const event of events) {
    if (event.type === "session_start") {
      const memory = event.memory as StartMemory | undefined;
      for (const pinned of memory?.pinned ?? []) seen.push(pinned.id);
    } else if (event.type === "user_message" && event.by === "memory" && Array.isArray(event.memories)) {
      for (const memory of event.memories as MemoryRef[]) seen.push(memory.id);
    } else if (event.type === "tool_call" && event.name === "memory_get") {
      const id = (event.arguments as { id?: unknown } | undefined)?.id;
      if (typeof id === "string") gets.set(event.toolCallId, id);
    } else if (event.type === "tool_result") {
      const message = event.message as { toolCallId?: unknown; toolName?: unknown; isError?: unknown } | undefined;
      const id = message?.toolName === "memory_get" && message.isError === false ? gets.get(message.toolCallId) : undefined;
      if (id) seen.push(id);
    }
  }
  return seen;
}
