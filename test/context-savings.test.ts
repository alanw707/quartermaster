import { expect, spyOn, test } from "bun:test";
import { encode } from "gpt-tokenizer/encoding/o200k_base";
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionEvent } from "../src/record.ts";
import { contextSavings, sessionSavings } from "../src/context/savings.ts";
import { FileOutputStore } from "../src/context/output-store.ts";
import { masksInForce } from "../src/context/masking.ts";

function previewEvents(outputs: { sha256: string }[], content: string): SessionEvent[] {
  const events: SessionEvent[] = outputs.map((shown, seq) => ({
    type: "tool_result", seq, time: "", message: { toolCallId: String(seq), details: { shown }, content },
  }));
  events.push({ type: "request", index: 1, seq: events.length, time: "" });
  return events;
}

test("prefetch skips outputs beyond the serial read budget", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qm-budget-"));
  const store = new FileOutputStore(dir);
  const large = store.put("oversized");
  const small = store.put("small original");
  truncateSync(large.path, 64 * 1024 * 1024);
  const files = spyOn(Bun, "file");
  try {
    const report = await sessionSavings(previewEvents([large, small], "x"), dir);
    expect(files.mock.calls.some(([path]) => String(path) === small.path)).toBe(false);
    expect(report.missing).toBe(2);
  } finally {
    files.mockRestore();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a large original does not prevent prefetching the next 256 small outputs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qm-mixed-"));
  const store = new FileOutputStore(dir);
  const reads = spyOn(FileOutputStore.prototype, "get");
  try {
    const outputs = [store.put("x".repeat(1_000_001)), ...Array.from({ length: 257 }, (_, i) => store.put("small " + i))];
    const events = previewEvents(outputs, "x");
    const savings = await sessionSavings(events, dir);
    expect(reads.mock.calls).toEqual([[outputs.at(-1)!.sha256]]);
    expect(savings).toEqual(contextSavings(events, dir));
  } finally {
    reads.mockRestore();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("desktop savings match serial counts across batches, duplicates, corrupt and missing originals", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qm-parallel-"));
  try {
    const store = new FileOutputStore(dir);
    const outputs = Array.from({ length: 20 }, (_, i) => store.put("output ".repeat(200) + i));
    const events = previewEvents([...outputs, outputs[0]!, { sha256: "0".repeat(64) }], "small");
    expect(await sessionSavings(events, dir)).toEqual(contextSavings(events, dir));
    writeFileSync(outputs[0]!.path, "corrupt");
    const report = await sessionSavings(events, dir);
    expect(report).toEqual(contextSavings(events, dir));
    expect(report.missing).toBe(3);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("session usage matches known reductions to reported attempts and counts cached tokens once", () => {
  const dir = mkdtempSync(join(tmpdir(), "qm-savings-"));
  try {
    const full = "contents ".repeat(200);
    const shown = new FileOutputStore(dir).put(full);
    const events = [
      { type: "tool_result", message: { toolCallId: "a", details: { shown }, content: "short" } },
      { type: "tool_result", message: { toolCallId: "b", content: "missing original" } },
      { type: "request", index: 1 },
      { type: "request_failed", request: 1, sent: false },
      { type: "request", index: 2 },
      { type: "request_failed", request: 2, sent: true },
      { type: "request", index: 3 },
      { type: "assistant_message", message: { usage: { input: 30, cacheRead: 50, cacheWrite: 20, output: 10 } } },
      { type: "request", index: 4 },
      { type: "assistant_message", message: { usage: { input: 0, output: 0 } } },
    ].map((event, seq) => ({ ...event, seq, time: "" }));
    const saved = encode(full).length - encode("short").length;
    const result = contextSavings(events, dir);
    expect(result).toMatchObject({ requests: 3, missing: 3, preview: saved * 3 });
    expect(result.usage).toEqual({ requests: 1, input: 30, cached: 50, written: 20, output: 10, saved, cacheReported: true });
    expect(contextSavings(events.slice(0, 7), dir).usage?.requests).toBe(0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("savings count each request once, replace masks inside summaries and ignore future transformations", () => {
  const dir = mkdtempSync(join(tmpdir(), "qm-reductions-"));
  try {
    const full = "large original output ".repeat(800);
    const text = "preview ".repeat(200);
    const shown = new FileOutputStore(dir).put(full);
    const events: SessionEvent[] = [];
    function record(type: string, fields: object) {
      events.push({ type, time: "", seq: events.length, ...fields });
    }
    record("request", { index: 1 });
    record("tool_result", { message: { role: "toolResult", toolName: "shell", toolCallId: "id", details: { shown }, content: [{ type: "text", text }] } });
    record("request", { index: 2 });
    record("context_masked", { rule: "repeat", toolCallIds: ["id"] });
    record("request", { index: 3 });
    record("history_summarised", { text: "first summary", range: { messages: 1 } });
    record("request", { index: 4 });
    record("history_summarised", { text: "replacement", range: { messages: 1 } });
    record("request", { index: 5 });
    const line = masksInForce(events).get("id")!;
    const baseline = encode(full).length;
    const preview = baseline - encode(text).length;
    const reference = encode(text).length - encode(line).length;
    expect(contextSavings(events, dir, 1)).toMatchObject({ preview: 0, reference: 0, bySeq: {} });
    expect(contextSavings(events, dir, 2).bySeq[1]).toMatchObject({ preview, reference: 0 });
    expect(contextSavings(events, dir, 3).bySeq[1]).toMatchObject({ preview, reference });
    expect(contextSavings(events, dir, 3).toolText).toEqual({ original: baseline, sent: encode(line).length });
    const final = contextSavings(events, dir, 5);
    expect(final.toolText).toBeUndefined();
    expect(Object.keys(final.bySeq)).toEqual(["7"]);
    expect(final.preview + final.summary).toBe(baseline - encode("replacement").length);
    const totals = contextSavings(events, dir);
    expect(totals.requests).toBe(5);
    expect(totals.preview + totals.reference + totals.summary).toBe(
      4 * baseline - [text, line, "first summary", "replacement"].reduce((n, t) => n + encode(t).length, 0));
    writeFileSync(shown.path, "wrong contents");
    expect(contextSavings(events, dir, 2)).toMatchObject({ missing: 1, preview: 0 });
    rmSync(shown.path);
    expect(contextSavings(events, dir, 2)).toMatchObject({ missing: 1, preview: 0 });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("large output savings survive preview changes and reject same-length corrupted originals", () => {
  const dir = mkdtempSync(join(tmpdir(), "qm-large-"));
  try {
    const full = "abc🌱".repeat(160_000);
    const shown = new FileOutputStore(dir).put(full);
    function report(text: string) {
      const events = [
        { type: "tool_result", message: { role: "toolResult", toolName: "read", toolCallId: "read1",
          details: { shown }, content: [{ type: "text", text }] } },
        { type: "context_masked", toolCallIds: ["read1"] },
        { type: "request", index: 1 },
        { type: "history_summarised", text: "end", range: { messages: 1 } },
        { type: "request", index: 2 },
      ].map((event, seq) => ({ ...event, seq, time: "" }));
      return contextSavings(events, dir);
    }
    const a = report("a".repeat(20_000));
    const b = report("a short preview");
    expect(a.approximateSize).toBe(true);
    expect(a.missing).toBe(0);
    expect(a.preview + a.reference + a.summary).toBe(b.preview + b.reference + b.summary);
    writeFileSync(shown.path, "z" + full.slice(1));
    expect(report("a short preview")).toMatchObject({ missing: 2, preview: 0 });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
