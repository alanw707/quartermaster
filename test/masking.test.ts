/**
 * Masking old tool outputs (milestone seven, ticket 07; ADR-0020): the pure
 * decision, and real sessions against the fake provider, where a masked
 * result goes as a one-line reference by a decision recorded before the
 * request, the record still explains every request, a continued session
 * keeps its masks, the Inspector names the batch, and `qm replay` measures it.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { applyMasks, chooseBatch, maskItems, maskText, resolveMasking, DEFAULT_MASKING_SETTINGS, type MaskItem } from "../src/context/masking.ts";
import { replay } from "../src/context/replay.ts";
import { FileOutputStore } from "../src/context/output-store.ts";
import { checkRecord } from "../src/rebuild-check.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

// ------------------------------------------------------------ the decision

const masking = { contextShare: 0.3, keep: 2 };
const LIMIT = 100_000;
const item = (id: string, chars: number, maskable = true): MaskItem => ({ id, chars, mask: maskable ? `[Output of read ${id}.txt, ${chars} characters, not resent: /o/${id}.txt]` : null });

test("masking is off by default; on, its share is three quarters of the handoff share, 0.6 with handoffs off, or the one set", () => {
  expect(resolveMasking(DEFAULT_MASKING_SETTINGS, 0.4)).toBeNull();
  expect(resolveMasking({ on: true, contextShare: null, keep: 10 }, 0.4)).toEqual({ contextShare: 0.4 * 0.75, keep: 10 });
  expect(resolveMasking({ on: true, contextShare: null, keep: 10 }, null)).toEqual({ contextShare: 0.6, keep: 10 });
  expect(resolveMasking({ on: true, contextShare: 0.5, keep: 4 }, 0.4)).toEqual({ contextShare: 0.5, keep: 4 });
});

test("no batch while the request is within the threshold", () => {
  const items = [item("a", 40_000), item("b", 40_000), item("c", 100), item("d", 100)];
  expect(chooseBatch(items, new Set(), { tokens: 30_000, limit: LIMIT, masking })).toBeNull();
  expect(chooseBatch(items, new Set(), { tokens: 30_001, limit: LIMIT, masking })).not.toBeNull();
});

test("a batch masks every maskable result older than the newest kept, in one go", () => {
  const items = [item("a", 40_000), item("small", 399), item("images", 40_000, false), item("b", 40_000), item("c", 40_000), item("d", 40_000)];
  const batch = chooseBatch(items, new Set(), { tokens: 60_000, limit: LIMIT, masking })!;
  // The newest two are kept; a short result and one that cannot be masked are left.
  expect(batch.toolCallIds).toEqual(["a", "b"]);
  expect(batch.savedTokens).toBe(Math.ceil((80_000 - items[0]!.mask!.length - items[3]!.mask!.length) / 4));
  expect(batch.reason).toContain("past 30% of the 100,000 limit; 2 tool outputs older than the newest 2 go as references");
});

test("what is already masked is not masked again, and a batch that would save under 5% of the limit does not run", () => {
  const items = [item("a", 40_000), item("b", 19_000), item("c", 100), item("d", 100)];
  // Masking b alone saves under 5,000 tokens: not worth a cache break.
  expect(chooseBatch(items, new Set(["a"]), { tokens: 60_000, limit: LIMIT, masking })).toBeNull();
  const more = [item("a", 40_000), item("b", 21_000), item("c", 100), item("d", 100)];
  expect(chooseBatch(more, new Set(["a"]), { tokens: 60_000, limit: LIMIT, masking })!.toolCallIds).toEqual(["b"]);
});

test("the line names the tool, what it was about, the size of the whole and where it is", () => {
  const stored = { chars: 57_000, path: "C:/home/sessions/s.outputs/abc.txt" };
  expect(maskText("read", { path: "src/big.ts" }, stored)).toBe("[Output of read src/big.ts, 57,000 characters, not resent: C:/home/sessions/s.outputs/abc.txt]");
  expect(maskText("shell", { command: "bun test\necho done" }, stored)).toContain("[Output of shell bun test, ");
  expect(maskText("use_tool", { name: "grep", arguments: { pattern: "TODO" } }, stored)).toContain("[Output of grep TODO, ");
  expect(maskText("browser", { url: "http://localhost:3000/", action: "screenshot" }, stored)).toContain("[Output of browser http://localhost:3000/, ");
  expect(maskText("tasks", {}, stored)).toContain("[Output of tasks, 57,000 characters");
});

test("masks replace only the masked results' content, and a result with an image or no stored output cannot be masked", () => {
  const shown = { sha256: "abc", chars: 5000, path: "/o/abc.txt" };
  const messages = [
    { role: "user", content: [{ type: "text", text: "go" }] },
    { role: "assistant", content: [{ type: "toolCall", id: "1", name: "read", arguments: { path: "a.txt" } }, { type: "toolCall", id: "2", name: "read", arguments: { path: "b.png" } }, { type: "toolCall", id: "3", name: "ls", arguments: {} }] },
    { role: "toolResult", toolCallId: "1", toolName: "read", content: [{ type: "text", text: "x".repeat(5000) }], details: { shown } },
    { role: "toolResult", toolCallId: "2", toolName: "read", content: [{ type: "text", text: "an image" }, { type: "image", data: "…" }], details: { shown } },
    { role: "toolResult", toolCallId: "3", toolName: "ls", content: [{ type: "text", text: "a.txt" }] },
  ];
  const items = maskItems(messages);
  expect(items.map((i) => [i.id, i.chars, i.mask !== null])).toEqual([["1", 5000, true], ["2", 8, false], ["3", 5, false]]);
  const sent = applyMasks(messages, new Map([["1", items[0]!.mask!]]));
  expect(sent[2]).toMatchObject({ role: "toolResult", toolCallId: "1", content: [{ type: "text", text: "[Output of read a.txt, 5,000 characters, not resent: /o/abc.txt]" }] });
  expect([sent[0], sent[1], sent[3], sent[4]]).toEqual([messages[0], messages[1], messages[3], messages[4]]);
});

// ---------------------------------------------------------- real sessions

const KEY = "sk-ant-test-0000-not-a-real-key";
// The whole of each file is returned: under the outline's 2,000 lines and under the cap given.
const RUN = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5", "--tool-output-cap", "100000"];
const BIG = Array.from({ length: 1900 }, (_, i) => `line ${i + 1} of a long file, padded out`).join("\n");

let fake: FakeProvider;
let box: Sandbox;
let env: Record<string, string>;
let core: Served | undefined;

beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  env = { QM_ANTHROPIC_BASE_URL: fake.url };
  await box.run(["login", "anthropic"], KEY + "\n");
  await Bun.write(`${box.work}/one.txt`, BIG);
  await Bun.write(`${box.work}/two.txt`, BIG);
  await Bun.write(`${box.work}/notes.txt`, "first line\nsecond line\n");
});

afterEach(async () => {
  await core?.stop();
  core = undefined;
  await fake.stop();
  box.cleanup();
});

const read = (id: string, path: string) => ({ id, name: "read", input: { path } });
/** Three reads, each in its own request, then a reply: four requests. */
const threeReads = (usage: { input: number; output: number; cacheRead?: number; cacheWrite?: number }[] = []) =>
  fake.script(
    { chunks: ["One."], toolUse: read("toolu_1", "one.txt"), ...(usage[0] ? { usage: usage[0] } : {}) },
    { chunks: ["Two."], toolUse: read("toolu_2", "two.txt"), ...(usage[1] ? { usage: usage[1] } : {}) },
    { chunks: ["Notes."], toolUse: read("toolu_3", "notes.txt"), ...(usage[2] ? { usage: usage[2] } : {}) },
    { chunks: ["Done."], ...(usage[3] ? { usage: usage[3] } : {}) },
  );
// Sonnet's limit is 200,000 tokens: past 5% of it (10,000), with the newest result kept.
const maskingOn = () => writeFileSync(join(box.home, "config.json"), JSON.stringify({ contextCap: 1, masking: { on: true, contextShare: 0.05, keep: 1 } }));

async function session(input: string, args = RUN): Promise<string> {
  const before = new Set(box.recordFiles());
  const result = await box.run(args, input, env);
  expect(result.stderr).not.toContain("error");
  expect(result.code).toBe(0);
  return basename(box.recordFiles().find((f) => !before.has(f))!, ".jsonl");
}

/** The text of each tool result a request carried, by tool call id. */
const resultsSent = (request: any): Record<string, string> =>
  Object.fromEntries(
    request.json.messages.flatMap((m: any) =>
      (Array.isArray(m.content) ? m.content : []).filter((p: any) => p.type === "tool_result").map((p: any) => [p.tool_use_id, typeof p.content === "string" ? p.content : (Array.isArray(p.content) ? p.content : []).map((c: any) => c.text).join("")]),
    ),
  );

test("a session with masking off sends every result whole and records no masking", async () => {
  threeReads();
  await session("read them\n");
  const events = box.records()[0]!;
  expect(events.find((e) => e.type === "session_start")!.masking).toBeUndefined();
  expect(events.some((e) => e.type === "context_masked")).toBe(false);
  expect(resultsSent(fake.requests[3])["toolu_1"]).toContain("line 1900 of a long file");
}, 60_000);

test("past the threshold, results older than the newest kept go as one-line references, by a decision recorded before the request", async () => {
  maskingOn();
  threeReads();
  await session("read them\n");
  const events = box.records()[0]!;

  expect(events.find((e) => e.type === "session_start")!.masking).toEqual({ contextShare: 0.05, keep: 1 });
  // Request 2 has only the newest result, which is kept. Request 3 masks the first; request 4 the second.
  expect(resultsSent(fake.requests[1])["toolu_1"]).toContain("line 1900 of a long file");
  const third = resultsSent(fake.requests[2]);
  expect(third["toolu_1"]).toMatch(/^\[Output of read one\.txt, [\d,]+ characters, not resent: .+\.outputs.+\.txt\]$/);
  expect(third["toolu_2"]).toContain("line 1900 of a long file");
  const store = new FileOutputStore(join(box.home, "sessions", basename(box.recordFiles()[0]!, ".jsonl") + ".outputs"));
  // An earlier hypothetical mask ceases to save tokens when the actual record masks that result.
  const early = replay(events, store, { masking: { contextShare: 0.01, keep: 0 } });
  expect(early.requests[1]!.tokens).toBeLessThan(early.requests[1]!.recordedTokens);
  expect(early.requests[3]!.tokens).toBe(early.requests[3]!.recordedTokens);
  const fourth = resultsSent(fake.requests[3]);
  expect(fourth["toolu_1"]).toBe(third["toolu_1"]!);
  expect(fourth["toolu_2"]).toMatch(/^\[Output of read two\.txt, /);
  expect(fourth["toolu_3"]).toContain("second line");

  // Each batch is in the record before the request it changed, and the record keeps what the model first saw.
  const order = events.filter((e) => e.type === "request" || e.type === "context_masked").map((e) => (e.type === "request" ? `request ${e.index}` : `masked ${(e.toolCallIds as string[]).join()}`));
  expect(order).toEqual(["request 1", "request 2", "masked toolu_1", "request 3", "masked toolu_2", "request 4"]);
  const batch = events.find((e) => e.type === "context_masked")!;
  expect(batch).toMatchObject({ rule: "mask", toolCallIds: ["toolu_1"] });
  expect(String(batch.reason)).toContain("past 5% of the 200,000 limit; 1 tool output older than the newest 1 go as references");
  const recorded = events.find((e) => e.type === "tool_result" && (e.message as any).toolCallId === "toolu_1")!;
  expect((recorded.message as any).content[0].text).toContain("line 1900 of a long file");
  // The record explains every request, masks applied; without them it would not.
  expect(checkRecord(events)).toEqual([]);
  expect(checkRecord(events.filter((e) => e.type !== "context_masked")).map((f) => f.index)).toEqual([3, 4]);
}, 60_000);

test("a continued session keeps its masks and its masking, whatever the settings say now", async () => {
  maskingOn();
  threeReads();
  const id = await session("read them\n");
  writeFileSync(join(box.home, "config.json"), JSON.stringify({ masking: { on: false } }));
  fake.script({ chunks: ["Still here."] });
  const continued = await box.run(["run", "--continue", id], "and now?\n", env);
  expect(continued.code).toBe(0);

  const fifth = resultsSent(fake.requests[4]);
  expect(fifth["toolu_1"]).toMatch(/^\[Output of read one\.txt, /);
  expect(fifth["toolu_2"]).toMatch(/^\[Output of read two\.txt, /);
  expect(fifth["toolu_3"]).toContain("second line");
  expect(checkRecord(box.records()[0]!)).toEqual([]);
}, 60_000);

test("the Inspector names the masking batch as the cause of the cache miss it made", async () => {
  maskingOn();
  threeReads([
    { input: 1000, output: 5, cacheWrite: 500 },
    { input: 500, output: 5, cacheRead: 15_000 },
    { input: 16_000, output: 5, cacheRead: 600 },
    { input: 500, output: 5, cacheRead: 600 },
  ]);
  const id = await session("read them\n");
  core = await serve(box);
  const third: any = await core.json(`/api/sessions/${id}/requests/3`);
  expect(third.cacheMiss).toBe(true);
  expect(third.cache.cause).toMatchObject({ against: 2, what: "masked" });
  expect(third.cache.cause.text).toContain("a masking batch sent 1 old tool output as references, from part ");
}, 60_000);

test("qm replay measures masking on a session recorded without it: the batches and the tokens saved", async () => {
  threeReads();
  const id = await session("read them\n");
  const plain = await box.run(["replay", id]);
  expect(plain.stdout).not.toContain("masking");

  const replayed = await box.run(["replay", id, "--mask", "0.05", "--keep", "1"]);
  expect(replayed.code).toBe(0);
  expect(replayed.stdout).toContain("masking past 5%");
  expect(replayed.stdout).toContain("masking: 2 batches, each breaking the cache once");
  expect(replayed.stdout).toContain("before request 3: 1 tool output as references");
  expect(replayed.stdout).toContain("before request 4: 1 tool output as references");
  expect(replayed.stdout).toMatch(/replayed rules \(.+, masking past 5%\): ≈ [\d.]+k tokens, -/);
  expect(replayed.stdout).toContain("Verified:");

  // A threshold no request passes: no batch, and the same tokens.
  const high = await box.run(["replay", id, "--mask", "0.9"]);
  expect(high.stdout).toContain("masking: 0 batches (no request passed 90% of the 180k limit with enough to mask)");
  expect((await box.run(["replay", id, "--mask", "2"])).stderr).toContain("--mask needs a share");
}, 60_000);

test("new masks preserve failure evidence while historical masks still rebuild", () => {
  const failure = { role: "toolResult", toolName: "shell", isError: true, toolCallId: "error",
    content: [{ type: "text", text: "fail".repeat(2000) }],
    details: { shown: { chars: 8000, sha256: "abc", path: "result.txt" } } };
  const nonzero = { ...failure, isError: false, details: { ...failure.details, exitCode: 1 } };
  const diagnostic = { ...nonzero, details: { ...failure.details, exitCode: 0 }, content: [{ type: "text", text: "[ERROR] failed step" }] };
  for (const text of ["[ERROR] failed step", "Assertion failed: missing", "\x1b[31mFAIL\x1b[0m src/foo.test.js", "Build FAILED."]) {
    expect(maskItems([{ ...diagnostic, content: [{ type: "text", text }] }], true)[0]!.mask).toBeNull();
  }
  expect(maskItems([{ ...diagnostic, content: [{ type: "text", text: "Tests: 0 failed, 42 passed" }] }], true)[0]!.mask).not.toBeNull();
  expect(maskItems([nonzero], true)[0]!.mask).toBeNull();
  expect(maskItems([nonzero])[0]!.mask).toContain("result.txt");
  expect(maskItems([failure], true)[0]!.mask).toBeNull();
  expect(maskItems([failure])[0]!.mask).toContain("result.txt");
});

test("cache-heavy requests defer small batches until pressure is high", () => {
  const items = [item("1", 25000), item("2", 100), item("3", 100)];
  const warm = { tokens: 50000, limit: LIMIT, masking, cache: { cacheRead: 45000, input: 300, cacheWrite: 0 } };
  expect(chooseBatch(items, new Set(), warm)).toBeNull();
  expect(chooseBatch(items, new Set(), { ...warm, tokens: 80000 })).not.toBeNull();
  expect(chooseBatch(items, new Set(), { ...warm, cache: undefined })).not.toBeNull();
});

test("Maximum only shortens a fresh identical read while the earlier whole result is visible", async () => {
  writeFileSync(join(box.home, "config.json"), JSON.stringify({ contextPolicy: "maximum" }));
  const contents = "unabridged line\n".repeat(300);
  await Bun.write(join(box.work, "one.txt"), contents);
  await Bun.write(join(box.work, "two.txt"), contents);
  fake.script(
    { chunks: [], toolUse: read("first", "one.txt") },
    { chunks: [], toolUse: read("second", "one.txt") },
    { chunks: [], toolUse: read("different", "two.txt") },
    { chunks: ["Done."] },
  );
  await session("read them\n");
  const sent = resultsSent(fake.requests[3]);
  expect(sent.first).toContain("unabridged line");
  expect(sent.second).toContain("Identical to earlier result");
  expect(sent.second).toContain(".outputs");
  expect(sent.different).toContain("unabridged line");
  const events = box.records()[0]!;
  expect(events.filter(e => e.type === "tool_result")).toHaveLength(3);
  expect(checkRecord(events)).toEqual([]);
}, 30000);

test("Maximum caps activation and minimum savings without changing Balanced", () => {
  const settings = { on: true, contextShare: null, keep: 0 };
  const maximum = resolveMasking(settings, 0.6, true)!;
  const balanced = resolveMasking(settings, 0.6)!;
  const decide = (policy: typeof maximum, tokens: number, chars = 33000, limit = 842400) =>
    chooseBatch([item("one", chars)], new Set(), { tokens, limit, masking: policy });
  expect(maximum.contextShare).toBe(0.2);
  expect(decide(maximum, 64000)).toBeNull();
  expect(decide(maximum, 64001)).not.toBeNull();
  expect(decide(maximum, 64001, 31000)).toBeNull();
  expect(decide(maximum, 20001, 21000, 100000)).not.toBeNull();
  expect(decide(balanced, 64001, 200000)).toBeNull();
  expect(decide(balanced, 400000)).toBeNull();
  expect(decide(resolveMasking({ ...settings, contextShare: 0.5 }, 0.6, true)!, 64001)).toBeNull();
});
