import { statSync } from "node:fs";
import type { SessionEvent } from "../record.ts";
import { localCount } from "../inspect.ts";
import { FileOutputStore, sha256Of } from "./output-store.ts";
import { masksInForce } from "./masking.ts";
import { isMessageEvent } from "./summary.ts";
import { estimate } from "./size.ts";

export type Reduction = { preview: number; reference: number; summary: number; missing: number };
export type Savings = Reduction & { toolText?: { original: number; sent: number }; requests: number; bySeq: Record<number, Reduction>; approximateSize: boolean };
const empty = (): Reduction => ({ preview: 0, reference: 0, summary: 0, missing: 0 });
function add(to: Reduction, delta: Reduction, sign = 1) {
  to.preview += sign * delta.preview;
  to.reference += sign * delta.reference;
  to.summary += sign * delta.summary;
  to.missing += sign * delta.missing;
}

// Text only. The original and replacement always use the same estimator.
// Charge a reduction once per subsequent request, never once per cache hit.
export function contextSavings(events: SessionEvent[], directory: string, request?: number): Savings {
  const result: Savings = { ...empty(), requests: 0, bySeq: {}, approximateSize: false };
  const store = new FileOutputStore(directory);
  const masks = masksInForce(events);
  const active = new Map<number, Reduction>();
  const tools = new Map<string, { seq: number; text: string }>();
  const messages: SessionEvent[] = [];
  const running = empty();
  // A denominator is meaningful only with intact originals and no summary
  // merging tool and conversation text. Bound work on very long histories.
  let previewTokens = 0, totalPreviews = 0, textBudget = 2_000_000;
  const maskIds = new Set<string>();
  const counts = new Map<string, number>();
  let remaining = 2_000_000;
  const tokens = (text: string) => localCount(text, "saving:" + sha256Of(text));
  function difference(full: string, sent: string) {
    if (full === sent) return 0;
    if (full.length + sent.length > Math.min(remaining, 256_000)) {
      result.approximateSize = true;
      return estimate(full.length) - estimate(sent.length);
    }
    remaining -= full.length + sent.length;
    return tokens(full) - tokens(sent);
  }
  function preview(shown: any, text: string, delta: Reduction) {
    if (!shown) { delta.missing++; return; }
    if (sha256Of(text) === shown.sha256) return;
    const hash = shown.sha256;
    if (typeof hash !== "string" || !/^[a-f0-9]{64}$/.test(hash)) { delta.missing++; return; }
    const key = hash + sha256Of(text);
    const cached = counts.get(key);
    if (cached !== undefined) { delta.preview = cached; return; }
    try {
      // Do not follow paths in session records. Keep giant outputs out of memory.
      const bytes = statSync(store.pathOf(hash)).size;
      if (bytes > 1_000_000 && Number.isSafeInteger(shown.chars) && shown.chars >= 0 && shown.chars <= bytes) {
        result.approximateSize = true;
        delta.preview = estimate(shown.chars) - estimate(text.length);
      } else {
        if (bytes > 1_000_000) { delta.missing++; return; }
        const full = store.get(hash);
        if (full === undefined || sha256Of(full) !== hash) { delta.missing++; return; }
        delta.preview = difference(full, text);
      }
      counts.set(key, delta.preview);
    } catch { delta.missing++; }
  }
  function mask(id: string) {
    const tool = tools.get(id);
    const line = masks.get(id);
    if (!tool || line === undefined || maskIds.has(id)) return;
    const delta = active.get(tool.seq);
    if (!delta) return;
    maskIds.add(id);
    delta.reference = difference(tool.text, line);
    running.reference += delta.reference;
  }
  let covered = 0, prefix = 0, lastSummary: number | undefined;
  for (const e of events) {
    if (isMessageEvent(e)) messages.push(e);
    if (e.type === "tool_result") {
      const m = e.message as any;
      const text = textOf(m);
      if (!text && !m?.details?.shown) continue;
      const delta = empty();
      preview(m?.details?.shown, text, delta);
      textBudget -= text.length;
      if (textBudget >= 0 && text.length <= 256_000 && !result.approximateSize && lastSummary === undefined) {
        previewTokens += tokens(text);
      } else textBudget = -1;
      active.set(e.seq, delta);
      add(running, delta);
      tools.set(m?.toolCallId, { seq: e.seq, text });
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
        prefix += tokens(textOf(item.message));
      }
      combined.summary = prefix - tokens(e.text);
      lastSummary = e.seq;
      active.set(e.seq, combined);
      add(running, combined);
    } else if (e.type === "request" && (request === undefined || request === e.index)) {
      result.requests++;
      totalPreviews += previewTokens;
      add(result, running);
      if (request !== undefined) {
        result.bySeq = Object.fromEntries(active);
        break;
      }
    }
  }
  if (textBudget >= 0 && totalPreviews && lastSummary === undefined && !result.missing && !result.approximateSize) {
    result.toolText = { original: totalPreviews + result.preview, sent: totalPreviews - result.reference };
  }
  return result;
}

function textOf(message: any): string {
  if (typeof message?.content === "string") return message.content;
  if (!Array.isArray(message?.content) || ["error", "aborted"].includes(message.stopReason)) return "";
  return message.content.map((block: any) => block.type === "text" ? block.text :
    block.type === "toolCall" ? JSON.stringify(block.arguments) : "").join("");
}
