import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileOutputStore } from "../src/context/output-store.ts";
import { searchEvidence } from "../src/context/evidence-search.ts";
import { preview, textOf } from "../src/context/preview.ts";
import { contextSavings } from "../src/context/savings.ts";
import { resultSearchTool } from "../src/tools/result-search.ts";
import type { SessionEvent } from "../src/record.ts";

let dir: string, store: FileOutputStore;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "qm-evidence-"));
  store = new FileOutputStore(join(dir, "here.outputs"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("evidence packs only consecutive canonical counters within successful shell previews", () => {
  const run = (from: number) => Array.from({ length: 80 }, (_, i) => "processed item " + (from + i));
  const body = [...run(0), "processed item 081", ...run(83), ...run(162), "final status pending", ...run(300)];
  const full = "Exit code: 0\n\n" + body.join("\r\n") + "\r\n";
  const render = (text = full, exitCode = 0, rules = ["slice", "evidence"], args: object = { head: 242, tail: 40 }) =>
    preview({ content: [{ type: "text", text }], details: { exitCode }, isError: false },
      { toolName: "shell", args, cap: 32000, rules, store });
  const packed = render();
  const result = textOf(packed.content);
  expect(result).toContain("processed item 081\r\nprocessed item 83");
  expect(result).toContain("processed item 162\r\nprocessed item 162");
  expect(result).toContain("final status pending");
  expect(result).toContain("not shown");
  const expanded = result.replace(/\[Same line for each final integer (\d+) through (\d+) inclusive, step 1\]\r/g,
    (_, a, b) => Array.from({ length: +b - +a + 1 }, (_, i) => "processed item " + (+a + i) + "\r").join("\n"));
  expect(result.length).toBeLessThan(expanded.length * 0.7);
  expect(expanded).toBe(textOf(render(full, 0, ["slice"]).content));
  expect(store.get((packed.details as any).shown.sha256)).toBe(full);
  for (const marker of ["warning: bad", "[stderr]", "\x1b[0m", "error: bad"]) {
    const text = full.replace("final status pending", marker);
    expect(textOf(render(text).content)).toBe(textOf(render(text, 0, ["slice"]).content));
  }
  expect(textOf(render(full, 1).content)).toBe(expanded);
  expect(textOf(render(full + run(400).join("\n").repeat(25), 0, ["evidence", "preview"], {}).content)).toContain("Same line");
  expect(textOf(render(full + run(400).join("\n").repeat(6), 0, ["evidence", "shell-preview"], { command: "collect" }).content)).toContain("Same line");
});

test("ranked batch locates actual lines, deduplicates and isolates sessions", async () => {
  const one = store.put("hello\n\nfailed build error\n");
  store.put("working\nwarning only");
  new FileOutputStore(join(dir, "other.outputs")).put("error foreign");
  const reply = await resultSearchTool({ cwd: dir }, () => store).execute("id",
    { queries: ["error build", "warning", "failed"] }, undefined);
  const text = textOf(reply.content);
  expect(text).toContain(one.sha256.slice(0,12) + ":3 failed build error");
  expect(text).toContain("warning only");
  expect(text.split("failed build error")).toHaveLength(2);
  expect(text).not.toContain("foreign");
  expect(existsSync(join(store.dir,"index.db"))).toBe(false);
});

test("search is bounded, cancellable and skips corrupt sources", async () => {
  const one = store.put("missing");
  writeFileSync(one.path, "forged");
  store.put("warning\n".repeat(1000));
  const result = await searchEvidence(store, ["warning", "forged"], 220);
  expect(result.text.length).toBeLessThanOrEqual(220);
  expect(result.skipped).toBe(1);
  expect(result.text).not.toContain("forged");
  expect(result.text).toContain("Partial");
  await expect(searchEvidence(store, ["!!!"], 220)).rejects.toThrow();
  await expect(searchEvidence(store, ["warning"], 220, AbortSignal.abort())).rejects.toThrow();
});

test("only an explicit, same-folder handoff provides previous results and leaves the old index untouched", async () => {
  const old = new FileOutputStore(join(dir, "old.outputs"));
  const hash = old.put("prior warning").sha256;
  const record = (cwd: string) => writeFileSync(join(dir, "old.jsonl"), JSON.stringify({ type: "session_start", sessionId: "old", cwd }) + "\n");
  const call = (parent?: string) => resultSearchTool({ cwd: dir }, () => store, parent)
    .execute("id", { previous: true, sha256: hash, lines: "1" }, undefined);
  record(dir);
  await expect(call()).rejects.toThrow();
  await expect(call("../old")).rejects.toThrow();
  expect(textOf((await call("old")).content)).toContain("prior warning");
  expect(existsSync(join(old.dir,"index.db"))).toBe(false);
  record(tmpdir());
  await expect(call("old")).rejects.toThrow();
});

function shorten(text: string, toolName = "shell", isError = false, args = {}) {
  return textOf(preview({ content: [{type:"text",text}], details: {}, isError },
    { store, toolName, args, cap: 30000, rules: ["evidence","preview"] }).content);
}

test("JSON keeps duplicate keys, large integers, escapes and whitespace in strings", () => {
  const json = '{' + ' '.repeat(2500) + '"a":9007199254740993, "a":"x  \\" y"}';
  const result = shorten(json, "mcp__local__query");
  expect(result).toStartWith('{"a":9007199254740993,"a":"x  \\" y"}');
  expect(result).toContain(store.dir);
  expect(shorten(json.slice(0,-1),"mcp__local__query")).toBe(json.slice(0,-1));
  expect(shorten(json, "read")).toBe(json);
});

test("homogeneous JSON arrays share keys without losing rows or precision", () => {
  const items = Array.from({length:80}, (_,n) => ({ sequenceNumber:n, testOutcome:"ok" }));
  const text = shorten(JSON.stringify(items),"mcp__local__query");
  const table = JSON.parse(text.split("\n")[0]!);
  expect(table.columns).toEqual(["sequenceNumber","testOutcome"]);
  expect(table.rows).toEqual(items.map(row=>Object.values(row)));
  const unsafe = JSON.stringify(items).replace('"sequenceNumber":0','"sequenceNumber":9007199254740993');
  expect(shorten(unsafe,"mcp__local__query")).toBe(unsafe);
});

test("test runs retain diagnostics, respect explicit ranges and bypass failed calls", () => {
  const text = "Exit code: 0\n\n" + "(pass) test case [1.23ms]\n".repeat(150) + "(fail) regression\nwarning: mismatch";
  expect(shorten(text)).toContain("150 passed");
  expect(shorten(text)).toContain("(fail) regression\nwarning: mismatch");
  expect(shorten(text,"shell",true)).toBe(text);
  expect(shorten(text,"shell",false,{tail:200})).toBe(text);
  expect(shorten(text + "\n[stderr]")).toBe(text + "\n[stderr]");
});

test("worker changes keep both sides, findings, questions and checks", () => {
  const fence = "\x60\x60\x60";
  const text = "## Job 1 of 1\nFinding\n### Open questions\nShip?\n### Checks\nfailed\n### Changes\n" +
    fence + "diff\ndiff --git a/a b/a\n@@ -1,3 +1,3 @@\n " + "same".repeat(600) + "\n-old\n+new\n" + fence;
  const out = shorten(text,"delegate");
  expect(out).toContain("Finding\n### Open questions\nShip?\n### Checks\nfailed");
  expect(out).toContain("-old\n+new");
  expect(out).toContain("unchanged diff lines omitted");
  expect(shorten(text.slice(0,-1),"delegate")).toBe(text.slice(0,-1));
});

test("an unused resident search tool still costs input on every request", () => {
  const events = [
    {type:"session_start",tools:[{name:"result_search",parameters:{}}]},
    {type:"request",index:1}, {type:"request",index:2}
  ].map((e,seq)=>({...e,seq,time:""})) as SessionEvent[];
  const report = contextSavings(events, store.dir);
  expect(report.retrieval!.net).toBeLessThan(0);
  expect(report.retrieval!.net).toBe(-report.retrieval!.overhead);
});

test("a missing original still charges known search overhead", () => {
  const events = [
    { type: "session_start", tools: [{ name: "result_search", parameters: {} }] },
    { type: "tool_result", message: { toolCallId: "a", content: "unavailable original" } },
    { type: "request", index: 1 }
  ].map((e, seq) => ({ ...e, seq, time: "" })) as SessionEvent[];
  const report = contextSavings(events, store.dir);
  expect(report.missing).toBe(1);
  expect(report.retrieval!.overhead).toBeGreaterThan(0);
  expect(report.retrieval!.net).toBe(-report.retrieval!.overhead);
});

test("net comparison charges retrieval arguments and results on every sent request, including via lookup", () => {
  const text = "retrieved answer";
  const events = [
    {type:"tool_call",name:"use_tool",inner:"result_search",toolCallId:"x",arguments:{queries:["answer"]}},
    {type:"tool_result",message:{toolCallId:"x",toolName:"use_tool",content:[{type:"text",text}],details:{shown:store.put(text)}}},
    {type:"request",index:1}, {type:"request",index:2}, {type:"request_failed",request:2,sent:false}, {type:"request",index:3}
  ].map((e,seq)=>({...e,seq,time:""})) as SessionEvent[];
  const first = contextSavings(events,store.dir,1).retrieval!;
  const all = contextSavings(events,store.dir).retrieval!;
  expect(first.overhead).toBeGreaterThan(2);
  expect(all.net).toBe(-2*first.overhead);
});
