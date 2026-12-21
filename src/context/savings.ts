import { closeSync, openSync, readSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { StringDecoder } from "node:string_decoder";
import type { SessionEvent } from "../record.ts";
import { localCount, reportedUsageByRequest } from "../inspect.ts";
import { FileOutputStore, sha256Of } from "./output-store.ts";
import { masksInForce } from "./masking.ts";
import { isMessageEvent } from "./summary.ts";
import { estimate } from "./size.ts";

export type Reduction = { preview: number; reference: number; summary: number; missing: number };
type Usage = { requests: number; input: number; output: number; cached: number; written: number; cacheReported: boolean; saved: number };
export type Savings = Reduction & { retrieval?: { overhead: number; net: number }; usage?: Usage; toolText?: { original: number; sent: number }; requests: number; bySeq: Record<number, Reduction>; approximateSize: boolean };
const empty = (): Reduction => ({ preview: 0, reference: 0, summary: 0, missing: 0 });
function add(to: Reduction, delta: Reduction, sign = 1) {
  to.preview += sign * delta.preview;
  to.reference += sign * delta.reference;
  to.summary += sign * delta.summary;
  to.missing += sign * delta.missing;
}

const SMALL_OUTPUT_BYTES = 1_000_000;
const PREFETCH_BYTES = 8 * 1024 * 1024;

function validHash(hash: unknown): hash is string {
  return typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash);
}

function needsOriginal(hash: string, text: string) {
  return sha256Of(text) !== hash;
}

function originalFile(store: FileOutputStore, hash: string) {
  const path = store.pathOf(hash);
  return { path, bytes: statSync(path).size };
}

const READ_BUDGET = 64 * 1024 * 1024;

// Reserve bytes in the same order as the serial pass, even for originals
// that bypass the buffer. Each distinct changed output consumes budget once.
export async function sessionSavings(events: SessionEvent[], directory: string) {
  const store = new FileOutputStore(directory);
  const pending = new Map<string, { path: string; bytes: number }>();
  const seen = new Set<string>();
  let remaining = READ_BUDGET;
  let buffered = 0;
  for (const event of events) {
    if (event.type !== "tool_result") continue;
    const message = event.message as any;
    const hash = message?.details?.shown?.sha256;
    if (!validHash(hash) || seen.has(hash) || !needsOriginal(hash, textOf(message))) continue;
    seen.add(hash);
    try {
      const file = originalFile(store, hash);
      if (file.bytes > remaining) continue;
      remaining -= file.bytes;
      if (!remaining && file.bytes > SMALL_OUTPUT_BYTES) break;
      if (file.bytes > SMALL_OUTPUT_BYTES || buffered + file.bytes > PREFETCH_BYTES) continue;
      buffered += file.bytes;
      pending.set(hash, file);
      if (pending.size >= 256 || buffered === PREFETCH_BYTES) break;
    } catch { /* the serial pass accounts for missing originals */ }
  }
  const queue = pending.entries();
  const texts = new Map<string, string>();
  await Promise.all(Array.from({ length: Math.min(8, pending.size) }, async () => {
    for (const [hash, { path, bytes }] of queue) {
      try {
        // Bound the read even if the file grows between stat and open.
        const buffer = await Bun.file(path).slice(0, bytes + 1).arrayBuffer();
        if (buffer.byteLength === bytes) texts.set(hash, Buffer.from(buffer).toString("utf8"));
      } catch { /* retry through the store */ }
    }
  }));
  return contextSavings(events, directory, undefined, texts);
}

// Text only. Each intermediate size is shared by both steps that use it.
// Charge a reduction once per subsequent request, never once per cache hit.
export function contextSavings(events: SessionEvent[], directory: string, request?: number, texts?: Map<string, string>): Savings {
  const result: Savings = { ...empty(), requests: 0, bySeq: {}, approximateSize: false };
  // A single-request projection ends at its request header, before the reply.
  const reported = request === undefined ? reportedUsageByRequest(events) : undefined;
  const unsent = new Set(events.filter(e => e.type === "request_failed" && e.sent === false).map(e => Number(e.request)));
  if (reported) result.usage = { requests: 0, input: 0, output: 0, cached: 0, written: 0, cacheReported: true, saved: 0 };
  const store = new FileOutputStore(directory);
  const masks = masksInForce(events);
  const active = new Map<number, Reduction>();
  const tools = new Map<string, { seq: number; size: number }>();
  const messages: SessionEvent[] = [];
  const running = empty();
  // A denominator is meaningful only with intact originals and no summary
  // merging tool and conversation text. Bound work on very long histories.
  let previewTokens = 0, totalPreviews = 0;
  const maskIds = new Set<string>();
  const sizes = new Map<number, number>();
  const originals = new Map<string, number | undefined>();
  let remaining = 2_000_000;
  let readBudget = READ_BUDGET;
  // Give each intermediate text one weight. Subtract that same weight when
  // replacing it, even if the tokenizer budget has since run out.
  function measure(text: string) {
    if (text.length > Math.min(remaining, 256_000)) {
      result.approximateSize = true;
      return estimate(text.length);
    }
    remaining -= text.length;
    return localCount(text, "saving:" + sha256Of(text));
  }
  function original(hash: string): number | undefined {
    if (originals.has(hash)) return originals.get(hash);
    originals.set(hash, undefined);
    try {
      const { path, bytes } = originalFile(store, hash);
      if (bytes > readBudget) return;
      readBudget -= bytes;
      let size: number;
      if (bytes > SMALL_OUTPUT_BYTES) {
        const chars = verifiedLength(path, hash, bytes);
        if (chars === undefined) return;
        result.approximateSize = true;
        size = estimate(chars);
      } else {
        const full = texts?.get(hash) ?? store.get(hash);
        if (full === undefined || sha256Of(full) !== hash) return;
        size = measure(full);
      }
      originals.set(hash, size);
      return size;
    } catch { return; }
  }
  function preview(hash: unknown, text: string, size: number, delta: Reduction) {
    if (!validHash(hash)) { delta.missing++; return; }
    if (!needsOriginal(hash, text)) return;
    const full = original(hash);
    if (full === undefined) delta.missing++;
    else delta.preview = full - size;
  }
  function mask(id: string) {
    const tool = tools.get(id);
    const line = masks.get(id);
    if (!tool || line === undefined || maskIds.has(id)) return;
    const delta = active.get(tool.seq);
    if (!delta) return;
    maskIds.add(id);
    delta.reference = tool.size - measure(line);
    running.reference += delta.reference;
  }
  // An alternate comparison excludes result_search entirely. Subtract its
  // unshortened text once per request: compression of those results is already
  // credited above. This also handles references and later history summaries.
  const searches = new Map<string, number>();
  const definitions = events.find(e => e.type === "session_start")?.tools;
  const definition = Array.isArray(definitions) && definitions.find(t => t?.name === "result_search");
  const schemaCost = definition ? measure(JSON.stringify(definition)) : 0;
  let retrieval = 0, overhead = 0;
  let covered = 0, prefix = 0, lastSummary: number | undefined;
  for (const e of events) {
    if (isMessageEvent(e)) messages.push(e);
    if (e.type === "tool_call" && (e.name === "result_search" || e.inner === "result_search"))
      searches.set(String(e.toolCallId), measure(JSON.stringify(e.arguments ?? {})));
    if (e.type === "tool_result") {
      const m = e.message as any;
      const text = textOf(m);
      if (!text && !m?.details?.shown) continue;
      const delta = empty();
      const size = measure(text);
      sizes.set(e.seq, size);
      preview(m?.details?.shown?.sha256, text, size, delta);
      if (m?.toolName === "result_search" || searches.has(m?.toolCallId))
        retrieval += size + delta.preview + (searches.get(m.toolCallId) ?? 0);
      // Attribute only the returned search definition when a shared lookup
      // also found unrelated tools. Its offsets are into the original result.
      const matches = m?.details?.lookupDefinitions?.definitions;
      if (m?.toolName === "tool_search" && Array.isArray(matches)) {
        const hit = matches.find(entry => entry?.name === "result_search");
        if (hit && Number.isInteger(hit.start) && Number.isInteger(hit.end) &&
            hit.start >= 0 && hit.end <= text.length && hit.end > hit.start)
          retrieval += measure(text.slice(hit.start, hit.end));
      }
      previewTokens += size;
      active.set(e.seq, delta);
      add(running, delta);
      tools.set(m?.toolCallId, { seq: e.seq, size });
    } else if (e.type === "context_masked" && Array.isArray(e.toolCallIds)) {
      for (const id of e.toolCallIds) mask(String(id));
    } else if (e.type === "history_summarised" && typeof e.text === "string") {
      const n = Number((e.range as any)?.messages);
      if (!Number.isInteger(n) || n < covered || n > messages.length) continue;
      // A later summary replaces the previous prefix. Restore the original
      // previews before comparing that prefix with the new summary.
      const combined = lastSummary === undefined ? empty() : active.get(lastSummary)!;
      if (lastSummary !== undefined) { add(running, combined, -1); active.delete(lastSummary); }
      while (covered < n) {
        const item = messages[covered++]!;
        const delta = active.get(item.seq);
        if (delta) {
          add(running, delta, -1);
          combined.preview += delta.preview;
          combined.missing += delta.missing;
          active.delete(item.seq);
        }
        prefix += sizes.get(item.seq) ?? measure(textOf(item.message));
      }
      combined.summary = prefix - measure(e.text);
      lastSummary = e.seq;
      active.set(e.seq, combined);
      add(running, combined);
    } else if (e.type === "request" && (request === undefined || request === e.index)) {
      if (unsent.has(Number(e.index)) || e.purpose !== undefined) continue;
      result.requests++;
      overhead += retrieval + schemaCost;
      // Keep the numerator and denominator on the same set of attempts. A
      // retry without usage is not a zero-token response.
      const tokens = reported?.get(e.seq);
      const usage = result.usage;
      if (usage && tokens && tokens.sent > 0) {
        usage.requests++;
        usage.input += tokens.input;
        usage.output += tokens.output;
        usage.cached += tokens.cached;
        usage.written += tokens.written;
        usage.cacheReported &&= tokens.cacheReported;
        usage.saved += running.preview + running.reference + running.summary;
      }
      totalPreviews += previewTokens;
      add(result, running);
      if (request !== undefined) {
        result.bySeq = Object.fromEntries(active);
        break;
      }
    }
  }
  if (totalPreviews && lastSummary === undefined && !result.missing && !result.approximateSize) {
    result.toolText = { original: totalPreviews + result.preview, sent: totalPreviews - result.reference };
  }
  // Missing originals invalidate a complete net estimate, but known retrieval
  // costs (including resident schemas) must still be counted and shown.
  if (overhead) result.retrieval = {
    overhead, net: result.preview + result.reference + result.summary - overhead,
  };
  return result;
}

function textOf(message: any): string {
  if (typeof message?.content === "string") return message.content;
  if (!Array.isArray(message?.content) || ["error", "aborted"].includes(message.stopReason)) return "";
  return message.content.map((block: any) => block.type === "text" ? block.text :
    block.type === "toolCall" ? JSON.stringify(block.arguments) : "").join("");
}

// Verify long outputs a chunk at a time. Never trust the length or path in a record.
function verifiedLength(path: string, hash: string, bytes: number) {
  const fd = openSync(path, "r");
  try {
    const digest = createHash("sha256");
    const buffer = Buffer.allocUnsafe(64 * 1024);
    const decoder = new StringDecoder("utf8");
    let chars = 0;
    for (let offset = 0; offset < bytes;) {
      const n = readSync(fd, buffer, 0, Math.min(buffer.length, bytes - offset), offset);
      if (!n) return;
      const chunk = buffer.subarray(0, n);
      digest.update(chunk);
      chars += decoder.write(chunk).length;
      offset += n;
    }
    if (digest.digest("hex") === hash) return chars + decoder.end().length;
  } finally { closeSync(fd); }
}
