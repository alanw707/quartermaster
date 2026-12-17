import { Database } from "bun:sqlite";
import { lstat, readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { firstLines } from "../record.ts";
import { FileOutputStore, sha256Of } from "./output-store.ts";

// The runner supplies the direct handoff link. No model-supplied project, ID or path.
export async function previousOutputs(current: FileOutputStore, parent: string, cwd: string) {
  if (!/^[\w-]+$/.test(parent)) throw Error("Invalid handoff");
  const record = join(current.dir, "..", parent + ".jsonl");
  const stat = await lstat(record);
  if (!stat.isFile() || stat.nlink !== 1) throw Error("Handoff unavailable");
  const start = JSON.parse(firstLines(record, 1, 16 * 1024 * 1024)[0]!);
  if (start.type !== "session_start" || start.sessionId !== parent || resolve(start.cwd) !== resolve(cwd))
    throw Error("Handoff belongs to another workspace");
  const dir = join(current.dir, "..", parent + ".outputs");
  if (!(await lstat(dir)).isDirectory()) throw Error("Invalid prior output folder");
  const store = new FileOutputStore(dir);
  store.close(); // find() must never rebuild the prior session's index
  return store;
}

export async function verifiedText(store: FileOutputStore, hash: string, limit: number) {
  if (!/^[a-f0-9]{64}$/.test(hash)) return;
  const path = store.pathOf(hash);
  const info = await lstat(path);
  if (!info.isFile() || info.nlink !== 1 || info.size > limit) return;
  const text = await readFile(path, "utf8");
  if (sha256Of(text) === hash) return text;
}

type Hit = { hash: string; line: number; excerpt: string };
const maxBytes = 32 * 1024 * 1024;
const maxRows = 50_000;
const maxFiles = 2_000;

// A transient, demand-only index. No index builds on tool writes, no second copy
// on disk, no stale hits after a restore. Search one scope per invocation.
export async function searchEvidence(store: FileOutputStore, queries: string[], cap: number, signal?: AbortSignal, allowed?: ReadonlySet<string>) {
  if (!queries.length || queries.length > 6) throw Error("Give 1–6 searches");
  const expressions = queries.map(q => {
    const words = q.match(/[\p{L}\p{N}]+/gu);
    if (!words || words.length > 12 || q.length > 160) throw Error("Use 1–12 words per search, up to 160 characters");
    return words.map(word => '"' + word + '"').join(" AND ");
  });
  const folder = await lstat(store.dir).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  if (!folder) return { text: "No stored outputs.", skipped: 0, hits: 0 };
  if (!folder.isDirectory()) throw Error("Invalid output folder");
  const db = new Database(":memory:");
  try {
    db.run("CREATE VIRTUAL TABLE evidence USING fts5(hash UNINDEXED, line UNINDEXED, body)");
    db.run("BEGIN");
    const add = db.prepare("INSERT INTO evidence VALUES (?, ?, ?)");
    let left = maxBytes, rows = 0, skipped = 0;
    const files = (await readdir(store.dir)).filter(f => /^[a-f0-9]{64}\.txt$/.test(f) && (!allowed || allowed.has(f.slice(0,64)))).sort();
    skipped += Math.max(0, files.length - maxFiles);
    const selected = files.slice(0, maxFiles);
    const prefixes = new Map<string, number>();
    for (const f of files) prefixes.set(f.slice(0,12), (prefixes.get(f.slice(0,12)) ?? 0) + 1);
    async function* contents() {
      for (let i = 0; i < selected.length; i += 8) {
        signal?.throwIfAborted();
        if (rows >= maxRows || left <= 0) { skipped += selected.length - i; return; }
        const batch = await Promise.all(selected.slice(i,i+8).map(async file => {
          const hash = file.slice(0,64);
          const text = await verifiedText(store, hash, Math.min(left, 4 * 1024 * 1024)).catch(() => undefined);
          return { hash, text };
        }));
        yield* batch;
      }
    }
    for await (const { hash, text } of contents()) {
      signal?.throwIfAborted();
      if (text === undefined || Buffer.byteLength(text) > left) { skipped++; continue; }
      left -= Buffer.byteLength(text);
      // Keep line numbers exact even for minified data. Split very long lines
      // into overlapping windows so a match near the end is still discoverable.
      let line = 0;
      outer: for (const match of text.matchAll(/[^\n]+|\n/g)) {
        if (match[0] === "\n") { line++; continue; }
        for (let i = 0; i < match[0].length; i += 1888) {
          if (rows >= maxRows) { skipped++; break outer; }
          add.run(hash, line + 1, match[0].slice(i, i + 2048));
          if (++rows % 512 === 0) { await new Promise<void>(done => setImmediate(done)); signal?.throwIfAborted(); }
          if (i + 2048 >= match[0].length) break;
        }
      }
    }
    db.run("COMMIT");
    const rank = db.query<Hit, [string]>("SELECT hash,line,snippet(evidence,2,'','','…',24) AS excerpt FROM evidence WHERE evidence MATCH ? ORDER BY rank, rowid LIMIT 4");
    const lists = expressions.map(q => rank.all(q));
    const seen = new Set<string>();
    const lines = [skipped ? "Partial search: " + skipped + " outputs skipped or incomplete." : "Ranked excerpts (hash:line)."];
    for (const [i, list] of lists.entries()) if (!list.length) lines.push("Q" + (i+1) + " no indexed matches.");
    let remaining = Math.min(2400, cap) - lines.join("\n").length;
    const firstShare = Math.max(64, Math.floor(remaining / expressions.length) - 24);
    for (let r = 0; r < 4; r++) for (const [i, list] of lists.entries()) {
      const hit = list[r];
      if (!hit) continue;
      const key = hit.hash + ":" + hit.line;
      if (seen.has(key)) continue;
      const short = hit.hash.slice(0,12);
      const label = "Q" + (i+1) + " " + (prefixes.get(short) === 1 ? short + ":" + hit.line : key) + " ";
      const room = r === 0 ? Math.min(420, firstShare) : 420;
      const excerpt = hit.excerpt.length > room ? hit.excerpt.slice(0,room-1) + "…" : hit.excerpt;
      if (remaining < label.length + excerpt.length + 1) continue;
      seen.add(key);
      lines.push(label + excerpt);
      remaining -= label.length + excerpt.length + 1;
    }
    if (!seen.size && lists.some(list => list.length)) lines.push("Matches exceed the output budget.");
    return { text: lines.join("\n").slice(0, cap), skipped, hits: seen.size };
  } finally { db.close(true); } // Finalize pending statements before returning to the agent.
}
