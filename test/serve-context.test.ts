import { contextReport } from "../src/context-report.ts";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { startFakeCopilot } from "./fake-copilot.ts";
import { failure, startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * The Context Usage Report through `qm serve`: for the last successful
 * request of each turn, its context by category against the model's limit,
 * and the largest parts of the session's last request, on records made by
 * real `qm run` sessions against the fake providers.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
// claude-sonnet-4-5 has a context limit of 200,000 tokens in the price table.
const SONNET = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"];

let fake: FakeProvider;
let box: Sandbox;
let env: Record<string, string>;
let core: Served | undefined;

beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  env = { QM_ANTHROPIC_BASE_URL: fake.url };
  await box.run(["login", "anthropic"], KEY + "\n");
  await Bun.write(`${box.work}/notes.txt`, "first line\nsecond line\n");
});

afterEach(async () => {
  await core?.stop();
  core = undefined;
  await fake.stop();
  box.cleanup();
});

async function session(args: string[], input: string): Promise<string> {
  const before = new Set(box.recordFiles());
  const result = await box.run(args, input, env);
  expect(result.code).toBe(0);
  return basename(box.recordFiles().find((f) => !before.has(f))!, ".jsonl");
}

const read = (id: string, path: string) => ({ toolUse: { id, name: "read", input: { path } } });
const sum = (categories: Record<string, number>) => Object.values(categories).reduce((a, b) => a + b, 0);

test("a turn's context is split by category, adding up to the reported total of its last successful request, against the model's limit", async () => {
  fake.script(
    { chunks: ["Reading."], ...read("toolu_r1", "notes.txt"), usage: { input: 1000, output: 20 } },
    { chunks: ["Read it."], usage: { input: 300, output: 10, cacheRead: 2000, cacheWrite: 100 } },
  );
  const id = await session(SONNET, "read the notes\n");

  core = await serve(box);
  const report = await core.json(`/api/sessions/${id}/context`);

  expect(report.estimated).toBe(true);
  expect(report.label).toContain("estimated");
  expect(report.limit).toEqual({ tokens: 200000, source: "price_table" });
  expect(report.turns).toHaveLength(1);
  const [turn] = report.turns;
  // The turn's last successful request is the second; its reported input total is 300 + 2000 + 100.
  expect(turn).toMatchObject({ turn: 1, request: 2, total: 2400, basis: "reported", countedLocally: false });
  expect(Object.keys(turn.categories)).toEqual(["system_prompt", "tool_definitions", "user_message", "model_reply", "tool_result"]);
  expect(sum(turn.categories)).toBe(2400);
  for (const tokens of Object.values(turn.categories)) expect(tokens).toBeGreaterThan(0);
  expect(turn.share).toBeCloseTo(2400 / 200000, 9);
  const events = box.records()[0]!;
  const switched = contextReport([...events, { ...events.at(-1)!, seq: events.at(-1)!.seq + 1,
    type: "model_changed", model: "new", contextLimit: { tokens: 8000 } }]);
  expect(switched.limit.tokens).toBe(8000);
  // A request that was still in flight at shutdown has no response and cannot replace request 1.
  const pending = contextReport(events.slice(0, events.findIndex(e => e.type === "request" && e.index === 2) + 1));
  expect(pending.lastRequest).toBe(1);
  expect(switched.turns[0]).toMatchObject({ limit: report.limit, share: turn.share });
}, 30_000);

test("each category grows across a multi-turn session with tool results, and a turn with no successful request is shown as such", async () => {
  await Bun.write(`${box.work}/more.txt`, "more text\n".repeat(200));
  fake.script(
    { chunks: ["Reading."], ...read("toolu_r1", "notes.txt"), usage: { input: 1000, output: 20 } },
    { chunks: ["Read it."], usage: { input: 1200, output: 10 } },
    failure({ status: 400, errorType: "invalid_request_error", errorMessage: "rejected" }),
    { chunks: ["Reading more."], ...read("toolu_r2", "more.txt"), usage: { input: 1300, output: 20 } },
    { chunks: ["Read that too."], usage: { input: 2000, output: 10, cacheRead: 600 } },
  );
  const id = await session(SONNET, "read the notes\nrejected\nread more\n");

  core = await serve(box);
  const report = await core.json(`/api/sessions/${id}/context`);

  expect(report.turns.map((t: any) => [t.turn, t.request])).toEqual([
    [1, 2],
    [2, null],
    [3, 5],
  ]);
  expect(report.turns[1].reason).toContain("no successful request");
  const [first, , third] = report.turns;
  expect(sum(first.categories)).toBe(1200);
  expect(sum(third.categories)).toBe(2600);
  expect(third.categories.tool_result).toBeGreaterThan(first.categories.tool_result);
  expect(third.categories.user_message).toBeGreaterThan(0);
  expect(third.categories.model_reply).toBeGreaterThan(0);
}, 30_000);

test("the largest parts of the session's last request are listed by size, the big tool result first, with turn, category and an excerpt", async () => {
  // Under 2,000 lines and under the cap, so the file is returned whole, not as an outline (milestone seven).
  await Bun.write(`${box.work}/big.txt`, "BIG FILE START\n" + "lorem ipsum dolor sit amet\n".repeat(1900));
  fake.script(
    { chunks: ["Reading."], ...read("toolu_r1", "notes.txt"), usage: { input: 1000, output: 20 } },
    { chunks: ["Read it."], usage: { input: 1200, output: 10 } },
    { chunks: ["Reading the big one."], ...read("toolu_r2", "big.txt"), usage: { input: 1300, output: 20 } },
    { chunks: ["Done."], usage: { input: 20000, output: 10 } },
    { chunks: ["One."], usage: { input: 20100, output: 5 } },
    { chunks: ["Two."], usage: { input: 20200, output: 5 } },
    { chunks: ["Three."], usage: { input: 20300, output: 5 } },
    { chunks: ["Four."], usage: { input: 20400, output: 5 } },
  );
  const id = await session([...SONNET, "--tool-output-cap", "100000"], "read the notes\nread big.txt\none\ntwo\nthree\nfour\n");

  core = await serve(box);
  const report = await core.json(`/api/sessions/${id}/context`);

  expect(report.lastRequest).toBe(8);
  expect(report.largestParts).toHaveLength(10);
  const [largest] = report.largestParts;
  expect(largest).toMatchObject({ turn: 2, category: "tool_result" });
  expect(largest.excerpt).toContain("BIG FILE START");
  expect(largest.excerpt).not.toContain("\n");
  expect(largest.excerpt.length).toBeLessThanOrEqual(121);
  const sizes = report.largestParts.map((p: any) => p.estimatedTokens);
  expect(sizes).toEqual([...sizes].sort((a, b) => b - a));
  // Each part carries the turn that added it.
  const notes = report.largestParts.find((p: any) => p.category === "tool_result" && p.excerpt.includes("first line"));
  expect(notes.turn).toBe(1);
  expect(report.largestParts.find((p: any) => p.category === "system_prompt").turn).toBe(1);
}, 30_000);

test("the largest parts carry the inspector's cache figures, a part the cache ended inside showing its estimated cached tokens", async () => {
  const long = "the long message ".repeat(6000).trim();
  fake.script(
    { chunks: ["One."], usage: { input: 100, output: 5, cacheWrite: 9900 } },
    { chunks: ["Two."], usage: { input: 5000, output: 5, cacheRead: 5000 } },
  );
  const id = await session(SONNET, `${long}\nbeta\n`);

  core = await serve(box);
  const report = await core.json(`/api/sessions/${id}/context`);
  const inspected = await core.json(`/api/sessions/${id}/requests/${report.lastRequest}`);

  const [largest] = report.largestParts;
  expect(largest).toMatchObject({ category: "user_message", cached: false, partlyCached: true });
  expect(largest.cachedTokens).toBeGreaterThan(0);
  for (const part of report.largestParts) {
    const same = inspected.parts[part.position];
    expect(part).toMatchObject({ estimatedTokens: same.estimatedTokens, cached: same.cached, partlyCached: same.partlyCached, cachedTokens: same.cachedTokens });
  }
}, 30_000);

test("with no context limit known the share is left out, and a turn whose response reported no usage is marked as counted locally", async () => {
  // The user's price table names the model without a context limit: the limit is unknown.
  mkdirSync(join(box.home, "prices"), { recursive: true });
  writeFileSync(
    join(box.home, "prices", "anthropic.json"),
    JSON.stringify({ models: { "claude-sonnet-4-5": { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 } } }),
  );
  fake.script({ chunks: ["Counted."], usage: { input: 900, output: 10 } }, { chunks: ["Not reported."], usage: null });
  const id = await session(SONNET, "one\ntwo\n");

  core = await serve(box);
  const report = await core.json(`/api/sessions/${id}/context`);

  expect(report.limit).toEqual({ tokens: null, source: null });
  expect(report.turns.map((t: any) => t.share)).toEqual([null, null]);
  expect(report.turns[0]).toMatchObject({ total: 900, basis: "reported", countedLocally: false });
  const local = report.turns[1];
  expect(local).toMatchObject({ basis: "counted_locally", countedLocally: true });
  expect(local.total).toBeGreaterThan(0);
  expect(sum(local.categories)).toBe(local.total);
}, 30_000);

test("the context limit the provider stated at session start wins over the price table", async () => {
  const copilot = startFakeCopilot();
  try {
    copilot.chat.script({ chunks: ["Hello."], usage: { input: 3200, output: 10, cacheRead: 0 } });
    await box.run(["login", "copilot"], "", copilot.env);
    const before = new Set(box.recordFiles());
    // gpt-4.1's listing gives a 64,000-token prompt limit; Copilot's price table gives none.
    expect((await box.run(["run", "--provider", "copilot", "--model", "gpt-4.1"], "hello\n", copilot.env)).code).toBe(0);
    const id = basename(box.recordFiles().find((f) => !before.has(f))!, ".jsonl");

    core = await serve(box);
    const report = await core.json(`/api/sessions/${id}/context`);

    expect(report.limit).toEqual({ tokens: 64000, source: "session_start" });
    expect(report.turns[0]).toMatchObject({ total: 3200, share: 0.05 });
  } finally {
    await copilot.stop();
  }
}, 30_000);
