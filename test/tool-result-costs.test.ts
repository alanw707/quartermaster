/**
 * Token efficiency across a whole task (milestone 7B, tickets 01 and 02):
 * every request in the Inspector with its usage as the provider reported it,
 * and each tool result's Tool Result Cost, on records made by real `qm run`
 * sessions against the fake provider and checked against what it received.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { countTokensLocally } from "../src/cost.ts";
import { allRequests, listRequests, toolResultCosts } from "../src/inspect.ts";
import type { SessionEvent } from "../src/record.ts";
import { failure, startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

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

async function session(input: string): Promise<string> {
  const before = new Set(box.recordFiles());
  const result = await box.run(RUN, input, env);
  expect(result.code).toBe(0);
  return basename(box.recordFiles().find((f) => !before.has(f))!, ".jsonl");
}

const read = (id: string, path: string) => ({ id, name: "read", input: { path } });

/** The text of each tool result a request carried, by tool call id, as the fake provider received it. */
const resultsSent = (request: any): Record<string, string> =>
  Object.fromEntries(
    request.json.messages.flatMap((m: any) =>
      (Array.isArray(m.content) ? m.content : []).filter((p: any) => p.type === "tool_result").map((p: any) => [p.tool_use_id, typeof p.content === "string" ? p.content : (Array.isArray(p.content) ? p.content : []).map((c: any) => c.text).join("")]),
    ),
  );

/** Each result's sends and estimated tokens, worked out from the requests the provider received, not from the record. */
function fromTheWire(): Record<string, { sent: number; tokens: number; first: number }> {
  const out: Record<string, { sent: number; tokens: number; first: number }> = {};
  for (const request of fake.requests) {
    for (const [id, text] of Object.entries(resultsSent(request))) {
      const seen = (out[id] ??= { sent: 0, tokens: 0, first: text.length });
      seen.sent += 1;
      seen.tokens += countTokensLocally(text.length);
    }
  }
  return out;
}

test("each tool result's cost is what the requests after it carried: its text, then its mask line once a batch masked it", async () => {
  writeFileSync(join(box.home, "config.json"), JSON.stringify({ contextCap: 1, masking: { on: true, contextShare: 0.05, keep: 1 } }));
  fake.script(
    { chunks: ["One."], toolUse: read("toolu_1", "one.txt") },
    { chunks: ["Two."], toolUse: read("toolu_2", "two.txt") },
    { chunks: ["Notes."], toolUse: read("toolu_3", "notes.txt") },
    { chunks: ["Done."] },
  );
  await session("read them\n");
  const events = box.records()[0]!;
  expect(events.filter((e) => e.type === "context_masked").map((e) => e.toolCallIds)).toEqual([["toolu_1"], ["toolu_2"]]);

  const costs = toolResultCosts(events);
  expect(costs.tools.map((t) => t.tool)).toEqual(["read"]);
  const calls = Object.fromEntries(costs.tools[0]!.calls.map((c) => [c.toolCallId, c]));
  // toolu_1 went whole in request 2 and masked in 3 and 4; toolu_2 whole in 3, masked in 4; toolu_3 whole in 4.
  expect(calls["toolu_1"]).toMatchObject({ tool: "read", subject: "one.txt", sent: 3, masked: 2 });
  expect(calls["toolu_2"]).toMatchObject({ subject: "two.txt", sent: 2, masked: 1 });
  expect(calls["toolu_3"]).toMatchObject({ subject: "notes.txt", sent: 1, masked: 0 });
  const wire = fromTheWire();
  for (const id of ["toolu_1", "toolu_2", "toolu_3"]) {
    expect(calls[id]!.sent).toBe(wire[id]!.sent);
    expect(calls[id]!.estimatedTokens).toBe(wire[id]!.tokens);
    expect(calls[id]!.characters).toBe(wire[id]!.first);
  }
  // The costliest first, and the sums.
  expect(costs.tools[0]!.calls.map((c) => c.toolCallId)).toEqual(["toolu_1", "toolu_2", "toolu_3"]);
  const total = wire["toolu_1"]!.tokens + wire["toolu_2"]!.tokens + wire["toolu_3"]!.tokens;
  expect(costs.tools[0]).toMatchObject({ sent: 6, estimatedTokens: total });
  expect(costs.estimatedTokens).toBe(total);
}, 60_000);

test("a failed request and its retry each count as carrying the results before them", async () => {
  fake.script(
    { chunks: ["Reading."], toolUse: read("toolu_r1", "notes.txt") },
    failure({ status: 529, errorType: "overloaded_error", errorMessage: "Overloaded", retryAfter: "0" }),
    { chunks: ["Read it."] },
  );
  await session("read the notes\n");
  const events = box.records()[0]!;
  expect(allRequests(events).map((r) => [r.index, r.failed, r.retry])).toEqual([
    [1, false, false],
    [2, true, false],
    [3, false, true],
  ]);
  const [call] = toolResultCosts(events).tools[0]!.calls;
  expect(call).toMatchObject({ toolCallId: "toolu_r1", tool: "read", subject: "notes.txt", sent: 2, masked: 0 });
  expect(call!.estimatedTokens).toBe(fromTheWire()["toolu_r1"]!.tokens);
}, 60_000);

test("a call through the lookup is named by the tool it used, and tools are ranked by their summed cost", () => {
  let seq = 0;
  const e = (type: string, fields: Record<string, unknown> = {}): SessionEvent => ({ seq: ++seq, time: "2026-01-01T00:00:00.000Z", type, ...fields }) as SessionEvent;
  const result = (id: string, name: string, text: string) => e("tool_result", { message: { role: "toolResult", toolCallId: id, toolName: name, content: [{ type: "text", text }] } });
  const events = [
    e("request", { index: 1 }),
    e("tool_call", { toolCallId: "a", name: "use_tool", inner: "grep", arguments: { name: "grep", arguments: { pattern: "TODO\nmore" } } }),
    result("a", "use_tool", "x".repeat(400)),
    e("tool_call", { toolCallId: "b", name: "shell", arguments: { command: "bun test" } }),
    result("b", "shell", "y".repeat(40)),
    e("request", { index: 2 }),
    e("tool_call", { toolCallId: "c", name: "shell", arguments: { command: "ls" } }),
    result("c", "shell", "z".repeat(4)),
    e("request", { index: 3 }),
    // Recorded after the last request: never sent.
    e("tool_call", { toolCallId: "d", name: "tasks", arguments: {} }),
    result("d", "tasks", "w".repeat(10)),
  ];
  const costs = toolResultCosts(events);
  expect(costs.tools.map((t) => [t.tool, t.estimatedTokens, t.sent])).toEqual([
    ["grep", 200, 2],
    ["shell", 21, 3],
    ["tasks", 0, 0],
  ]);
  expect(costs.tools[0]!.calls[0]).toEqual({ toolCallId: "a", tool: "grep", subject: "TODO", characters: 400, sent: 2, masked: 0, estimatedTokens: 200 });
  expect(costs.tools[1]!.calls.map((c) => [c.subject, c.estimatedTokens])).toEqual([
    ["bun test", 20],
    ["ls", 1],
  ]);
  expect(costs.tools[2]!.calls[0]).toMatchObject({ subject: "", characters: 10, sent: 0, estimatedTokens: 0 });
  expect(costs.estimatedTokens).toBe(221);
});

test("the API lists every request with uncached input, cache reads and writes as reported, null for none, and serves the tool result costs", async () => {
  fake.script(
    { chunks: ["Reading."], toolUse: read("toolu_r1", "notes.txt"), usage: { input: 100, output: 20, cacheRead: 900, cacheWrite: 50 } },
    { chunks: ["Read it."], usage: null },
    { chunks: ["Again."], usage: { input: 300, output: 10, cacheRead: 0 } },
  );
  const id = await session("read the notes\nagain\n");
  const events = box.records()[0]!;
  expect(listRequests(events)).toEqual(allRequests(events));
  core = await serve(box);

  const list = await core.json(`/api/sessions/${id}/requests`);
  expect(list.requests.map((r: any) => r.tokens)).toEqual([
    { sent: 1050, input: 100, cached: 900, written: 50, output: 20, cacheReported: true },
    null,
    { sent: 300, input: 300, cached: 0, written: 0, output: 10, cacheReported: true },
  ]);
  // A request whose response reported nothing is not a cache miss either: nothing is known of its cache.
  expect(list.requests.map((r: any) => r.cacheMiss)).toEqual([false, false, true]);

  const costs = await core.json(`/api/sessions/${id}/tool-results`);
  expect(costs).toEqual(toolResultCosts(events));
  expect(costs.tools[0]).toMatchObject({ tool: "read", sent: 2 });
  expect((await core.api(`/api/sessions/no-such-session/tool-results`)).status).toBe(404);
}, 60_000);

test("the profiler distinguishes identical reads from changed files and different slices", async () => {
  fake.script(
    { chunks: [], toolUse: read("first", "notes.txt") },
    { chunks: [], toolUse: read("same", "notes.txt") },
    { chunks: ["Done."] },
  );
  await session("read twice\n");
  const events = box.records()[0]!;
  const calls = () => toolResultCosts(events).tools[0]!.calls;
  expect(calls()[1]!.repeatOf).toBe("first");
  const last = events.findLast(e => e.type === "tool_result")!.message as any;
  const digest = last.details.shown.sha256;
  last.details.shown.sha256 = "changed";
  expect(calls()[1]!.repeatOf).toBeUndefined();
  last.details.shown.sha256 = digest;
  const call = events.findLast(e => e.type === "tool_call")!;
  call.arguments = { path: "notes.txt", offset: 1 };
  expect(calls()[1]!.repeatOf).toBeUndefined();
});
