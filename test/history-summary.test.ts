/**
 * History summaries (milestone 7B, ticket 05; ADR-0028), an experiment off by
 * default: the pure decision, and real sessions against the fake provider,
 * where the older messages go as one summary by a decision recorded before the
 * request, no tool call is parted from its result, the record still explains
 * every request, a continued session keeps its summary, the Inspector names it,
 * and `qm replay --summarise` measures it.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { applySummary, chooseSummary, DEFAULT_HISTORY_SETTINGS, resolveSummarising, summaryCut, summaryInForce, summaryText } from "../src/context/summary.ts";
import { replay } from "../src/context/replay.ts";
import { FileOutputStore } from "../src/context/output-store.ts";
import { checkRecord } from "../src/rebuild-check.ts";
import { inspectRequest, toolResultCosts } from "../src/inspect.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

// ------------------------------------------------------------ the decision

const shown = (id: string, chars: number) => ({ sha256: id, chars, path: `/o/${id}.txt` });
const user = (text: string) => ({ role: "user", content: [{ type: "text", text }] });
const call = (id: string, path: string, text = "") => ({ role: "assistant", stopReason: "toolUse", content: [...(text ? [{ type: "text", text }] : []), { type: "toolCall", id, name: "read", arguments: { path } }] });
const result = (id: string, chars: number) => ({ role: "toolResult", toolCallId: id, toolName: "read", content: [{ type: "text", text: "x".repeat(chars) }], details: { shown: shown(id, chars) } });
const reply = (text: string) => ({ role: "assistant", stopReason: "stop", content: [{ type: "text", text }] });

/** A task, then four reads of 40,000 characters each. */
const conversation = [user("Read the four files."), call("1", "a.ts", "Reading a."), result("1", 40_000), call("2", "b.ts"), result("2", 40_000), call("3", "c.ts"), result("3", 40_000), call("4", "d.ts"), result("4", 40_000)];
const summarising = { contextShare: 0.3, keep: 2 };
const LIMIT = 100_000;

test("summaries are off by default; on, the share follows masking's rule, or the one set", () => {
  expect(DEFAULT_HISTORY_SETTINGS).toEqual({ summarise: false, contextShare: null, keep: 20 });
  expect(resolveSummarising(DEFAULT_HISTORY_SETTINGS, 0.5)).toBeNull();
  expect(resolveSummarising({ summarise: true, contextShare: null, keep: 20 }, 0.4)).toEqual({ contextShare: 0.4 * 0.75, keep: 20 });
  expect(resolveSummarising({ summarise: true, contextShare: null, keep: 20 }, null)).toEqual({ contextShare: 0.6, keep: 20 });
  expect(resolveSummarising({ summarise: true, contextShare: 0.1, keep: 6 }, 0.5)).toEqual({ contextShare: 0.1, keep: 6 });
});

test("the cut is always at a reply, so no tool call is parted from its result", () => {
  // keep 2: the newest two messages are call 4 and its result; the cut is at call 4.
  expect(summaryCut(conversation, 2)).toBe(7);
  // keep 1 would leave result 4 alone: the cut moves back to its call.
  expect(summaryCut(conversation, 1)).toBe(7);
  expect(summaryCut(conversation, 3)).toBe(5);
  // Nothing before the first reply, and nothing at or before the summary in force.
  expect(summaryCut(conversation.slice(0, 2), 1)).toBe(1);
  expect(summaryCut(conversation.slice(0, 1), 1)).toBeNull();
  expect(summaryCut(conversation, 2, 7)).toBeNull();
  // A reply that failed is never where a summary ends: it is not sent.
  const failed = [...conversation.slice(0, 7), { ...call("4", "d.ts"), stopReason: "error" }, result("4", 10)];
  expect(summaryCut(failed, 2)).toBe(5);
  for (let keep = 1; keep < conversation.length; keep++) {
    const cut = summaryCut(conversation, keep);
    if (cut === null) continue;
    const kept = conversation.slice(cut);
    const calls = kept.flatMap((m: any) => (m.role === "assistant" ? m.content.filter((p: any) => p.type === "toolCall").map((p: any) => p.id) : []));
    const results = kept.filter((m: any) => m.role === "toolResult").map((m: any) => m.toolCallId);
    expect(results).toEqual(calls);
  }
});

test("the summary is written from the messages: the user's words, the replies trimmed, each call as one line", () => {
  expect(summaryText([call("1", "a.ts"), { ...result("1", 10), details: { exitCode: 2 } }])).toContain("exit 2, ");
  const text = summaryText([...conversation.slice(0, 5), reply("y".repeat(500))]);
  expect(text).toStartWith("[Summary of the conversation's first 6 messages, written by Quartermaster from the session record, not by a model.");
  expect(text).toContain("\n\nUser: Read the four files.");
  expect(text).toContain("\n\nAssistant: Reading a.\n- read a.ts: 40,000 characters, stored: /o/1.txt\n- read b.ts: 40,000 characters, stored: /o/2.txt");
  expect(text).toContain(`Assistant: ${"y".repeat(300)}... [200 more characters]`);
  expect(text).not.toContain("xxxx");
  // The same messages, the same text.
  expect(summaryText([...conversation.slice(0, 5), reply("y".repeat(500))])).toBe(text);
});

test("no summary within the threshold, and none that would save under 5% of the limit", () => {
  expect(chooseSummary(conversation, null, { tokens: 30_000, limit: LIMIT, summarising })).toBeNull();
  const batch = chooseSummary(conversation, null, { tokens: 30_001, limit: LIMIT, summarising })!;
  expect(batch.messages).toBe(7);
  expect(batch.reason).toContain("past 30% of the 100,000 limit; the first 7 messages, older than the newest 2, go as one summary, saving ≈ ");
  expect(batch.savedTokens).toBeGreaterThan(29_000);
  // Applied: one user message, then the kept call and its result.
  const sent = applySummary(conversation, batch);
  expect(sent).toHaveLength(3);
  expect(sent[0]).toMatchObject({ role: "user", content: [{ type: "text", text: batch.text }] });
  expect(sent.slice(1)).toEqual(conversation.slice(7));
  // Small results: the summary saves too little to break the cache for.
  const small = conversation.map((m: any) => (m.role === "toolResult" ? result(m.toolCallId, 1000) : m));
  expect(chooseSummary(small, null, { tokens: 60_000, limit: LIMIT, summarising })).toBeNull();
});

test("the newest summary recorded is the one in force", () => {
  const events: any[] = [
    { seq: 0, type: "session_start" },
    { seq: 5, type: "history_summarised", range: { messages: 3 }, text: "first" },
    { seq: 9, type: "history_summarised", range: { messages: 7 }, text: "second" },
  ];
  expect(summaryInForce(events, 5)).toBeNull();
  expect(summaryInForce(events, 9)).toEqual({ messages: 3, text: "first" });
  expect(summaryInForce(events)).toEqual({ messages: 7, text: "second" });
});

// ---------------------------------------------------------- real sessions

const KEY = "sk-ant-test-0000-not-a-real-key";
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
// Sonnet's limit is 200,000 tokens: past 5% of it (10,000), with the newest two messages kept.
const summariesOn = () => writeFileSync(join(box.home, "config.json"), JSON.stringify({ contextCap: 1, history: { summarise: true, contextShare: 0.05, keep: 2 } }));

async function session(input: string, args = RUN): Promise<string> {
  const before = new Set(box.recordFiles());
  const result = await box.run(args, input, env);
  expect(result.stderr).not.toContain("error");
  expect(result.code).toBe(0);
  return basename(box.recordFiles().find((f) => !before.has(f))!, ".jsonl");
}

/** Each message a request carried, as role and the kinds of its parts (`text`, `tool_use <id>`, `tool_result <id>`). */
const shape = (request: any): string[] =>
  request.json.messages.map((m: any) => `${m.role}: ${(Array.isArray(m.content) ? m.content : [{ type: "text" }]).map((p: any) => (p.type === "tool_use" ? `tool_use ${p.id}` : p.type === "tool_result" ? `tool_result ${p.tool_use_id}` : p.type)).join(", ")}`);
const firstText = (request: any): string => {
  const content = request.json.messages[0].content;
  return typeof content === "string" ? content : content.find((p: any) => p.type === "text").text;
};

/** Every tool call a request carries has its result, and every result its call. */
function callsWithResults(request: any): void {
  const parts = request.json.messages.flatMap((m: any) => (Array.isArray(m.content) ? m.content : []));
  expect(parts.filter((p: any) => p.type === "tool_result").map((p: any) => p.tool_use_id)).toEqual(parts.filter((p: any) => p.type === "tool_use").map((p: any) => p.id));
}

test("with summaries off (the default), every message is sent and nothing is recorded", async () => {
  threeReads();
  await session("read them\n");
  const events = box.records()[0]!;
  expect(events.find((e) => e.type === "session_start")!.summarise).toBeUndefined();
  expect(events.some((e) => e.type === "history_summarised")).toBe(false);
  expect(firstText(fake.requests[3])).toBe("read them");
}, 60_000);

test("past the threshold, the older messages go as one summary, by a decision recorded before the request", async () => {
  summariesOn();
  threeReads();
  await session("read them\n");
  const events = box.records()[0]!;
  expect(events.find((e) => e.type === "session_start")!.summarise).toEqual({ contextShare: 0.05, keep: 2 });

  // Request 2 carries everything: only the task is old enough, and summarising it saves nothing.
  expect(shape(fake.requests[1])).toEqual(["user: text", "assistant: text, tool_use toolu_1", "user: tool_result toolu_1"]);
  // Request 3: the task, the first call and its result as one summary; the newest call and its result as they were.
  expect(shape(fake.requests[2])).toEqual(["user: text", "assistant: text, tool_use toolu_2", "user: tool_result toolu_2"]);
  const third = firstText(fake.requests[2]);
  expect(third).toStartWith("[Summary of the conversation's first 3 messages, written by Quartermaster");
  expect(third).toContain("User: read them");
  expect(third).toMatch(/Assistant: One\.\n- read one\.txt: [\d,]+ characters, stored: .+\.outputs.+\.txt/);
  expect(third).not.toContain("line 1900 of a long file");
  // Request 4: a second summary, of the first five messages, replaces the first whole.
  expect(shape(fake.requests[3])).toEqual(["user: text", "assistant: text, tool_use toolu_3", "user: tool_result toolu_3"]);
  const fourth = firstText(fake.requests[3]);
  expect(fourth).toStartWith("[Summary of the conversation's first 5 messages");
  expect(fourth).toMatch(/- read one\.txt: .+\n\nAssistant: Two\.\n- read two\.txt: /);
  for (const request of fake.requests) callsWithResults(request);

  // Each summary is in the record before the request that first carried it, with its range and its text.
  const order = events.filter((e) => e.type === "request" || e.type === "history_summarised").map((e) => (e.type === "request" ? `request ${e.index}` : `summarised ${(e.range as any).messages}`));
  expect(order).toEqual(["request 1", "request 2", "summarised 3", "request 3", "summarised 5", "request 4"]);
  const first = events.find((e) => e.type === "history_summarised")!;
  const messageSeqs = events.filter((e) => ["user_message", "assistant_message", "tool_result"].includes(e.type)).map((e) => e.seq);
  expect(first).toMatchObject({ rule: "summarise", text: third, range: { messages: 3, fromSeq: messageSeqs[0], toSeq: messageSeqs[2] } });
  expect(String(first.reason)).toContain("past 5% of the 200,000 limit; the first 3 messages, older than the newest 2, go as one summary");
  expect(first.savedTokens).toBeGreaterThan(10_000);
  // The record keeps every message as it was; it explains every request with the summaries, and without them it would not.
  expect((events.find((e) => e.type === "tool_result")!.message as any).content[0].text).toContain("line 1900 of a long file");
  expect(checkRecord(events)).toEqual([]);
  expect(checkRecord(events.filter((e) => e.type !== "history_summarised")).map((f) => f.index)).toEqual([3, 4]);
  // Even if the summary covers a recall, it is its own event, not the original note.
  const withRecall = events.map(e => e.seq === messageSeqs[0] ? { ...e, by: "memory" } : e);
  const recallCategories = (index: number) => {
    const request = inspectRequest(withRecall, index);
    if (!request?.verified || !request.rebuildCheck.ok) throw new Error("request and messages must verify");
    return request.parts.flatMap(p => p.breakdown ?? []).map(section => section.category);
  };
  expect(recallCategories(1)).toContain("recalled_memory");
  expect(recallCategories(3)).not.toContain("recalled_memory");
  // The Inspector's cost of each result stops at the summary that covers it.
  const costs = toolResultCosts(events);
  const sent = Object.fromEntries(costs.tools.flatMap((t) => t.calls).map((c) => [c.toolCallId, c.sent]));
  expect(sent).toEqual({ toolu_1: 1, toolu_2: 1, toolu_3: 1 });
}, 60_000);

test("a continued session keeps its summary and its settings, whatever the settings say now", async () => {
  summariesOn();
  threeReads();
  const id = await session("read them\n");
  writeFileSync(join(box.home, "config.json"), JSON.stringify({ history: { summarise: false } }));
  fake.script({ chunks: ["Still here."] });
  const continued = await box.run(["run", "--continue", id], "and now?\n", env);
  expect(continued.code).toBe(0);

  expect(firstText(fake.requests[4])).toBe(firstText(fake.requests[3]));
  expect(shape(fake.requests[4])).toEqual(["user: text", "assistant: text, tool_use toolu_3", "user: tool_result toolu_3", "assistant: text", "user: text"]);
  const events = box.records()[0]!;
  expect(checkRecord(events)).toEqual([]);
}, 60_000);

test("the Inspector names the summary as the cause of the cache miss it made", async () => {
  summariesOn();
  threeReads([
    { input: 1000, output: 5, cacheWrite: 500 },
    { input: 500, output: 5, cacheRead: 15_000 },
    { input: 16_000, output: 5, cacheRead: 0 },
    { input: 500, output: 5, cacheRead: 600 },
  ]);
  const id = await session("read them\n");
  core = await serve(box);
  const third: any = await core.json(`/api/sessions/${id}/requests/3`);
  expect(third.cacheMiss).toBe(true);
  expect(third.cache.cause).toMatchObject({ against: 2, what: "summarised" });
  expect(third.cache.cause.text).toContain("a history summary sent the conversation's first 3 messages as one");
  expect(third.rebuildCheck.ok).toBe(true);
}, 60_000);

test("qm replay --summarise measures summaries on a session recorded without them", async () => {
  threeReads();
  const id = await session("read them\n");
  const events = box.records()[0]!;
  const store = new FileOutputStore(join(box.home, "sessions", id + ".outputs"));
  const index = events.findIndex(e => e.type === "request" && e.index === 4);
  const switchEvent = { type: "model_changed", time: events[index]!.time, seq: events[index]!.seq - 0.5, model: "unknown" };
  const switched = [...events.slice(0, index), switchEvent, ...events.slice(index).filter(e => e.type !== "turn_usage")];
  const continued = replay(switched.map(e => e.type === "session_start" ? { ...e, contextLimit: { tokens: 200000 } } : e),
    store, { summarising: { contextShare: 0.05, keep: 2 } });
  expect(continued.summaries!.batches.map(b => b.beforeRequest)).toEqual([3]);
  expect(continued.requests[3]!.tokens).toBeLessThan(continued.requests[3]!.recordedTokens);
  const late = [...events.slice(0, index), switchEvent, ...events.slice(index)];
  const fallback = replay(late.map(e => e.type === "session_start" ? { ...e, contextLimit: undefined } : e),
    store, { masking: { contextShare: 0.05, keep: 1 } });
  expect(fallback.masking!.batches.map(b => b.beforeRequest)).toEqual([4]);
  const plain = await box.run(["replay", id]);
  expect(plain.stdout).not.toContain("summar");

  const replayed = await box.run(["replay", id, "--summarise", "0.05", "--keep", "2"]);
  expect(replayed.code).toBe(0);
  expect(replayed.stdout).toContain("summaries past 5%");
  expect(replayed.stdout).toContain("summaries: 2, each breaking the cache once");
  expect(replayed.stdout).toContain("before request 3: the first 3 messages as one summary");
  expect(replayed.stdout).toContain("before request 4: the first 5 messages as one summary");
  expect(replayed.stdout).toMatch(/replayed rules \(.+, summaries past 5%\): ≈ [\d.]+k tokens, -/);
  expect(replayed.stdout).toContain("Verified:");

  const high = await box.run(["replay", id, "--summarise", "0.9"]);
  expect(high.stdout).toContain("summaries: 0 (no request passed 90% of the 180k limit with enough to summarise)");
  expect((await box.run(["replay", id, "--summarise", "0"])).stderr).toContain("--summarise needs a share");
  expect((await box.run(["replay", id, "--summarise", "0.1", "--mask", "0.1"])).stderr).toContain("give --mask or --summarise, not both");
}, 60_000);

test("qm replay --summarise refuses a session that already summarised its history", async () => {
  summariesOn();
  threeReads();
  const id = await session("read them\n");
  const replayed = await box.run(["replay", id, "--summarise", "0.05"]);
  expect(replayed.code).not.toBe(0);
  expect(replayed.stderr).toContain("already summarised its history");
  // Replayed as it is, it verifies: the recorded summaries rebuild every request.
  const plain = await box.run(["replay", id]);
  expect(plain.code).toBe(0);
  expect(plain.stdout).toContain("Verified:");
}, 60_000);
