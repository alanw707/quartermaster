import { expect, test } from "bun:test";
import { encode } from "gpt-tokenizer/encoding/o200k_base";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionEvent } from "../src/record.ts";
import { contextSavings } from "../src/context/savings.ts";
import { FileOutputStore } from "../src/context/output-store.ts";
import { masksInForce } from "../src/context/masking.ts";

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
