import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * Suggestions through `qm serve`: fixed rules over the most recent session
 * records, each with its figures and the sessions it came from. Records are
 * made by real `qm run` sessions against the fake Anthropic provider; each
 * rule gets a session built to trip it and one built not to.
 *
 * Sessions that should trip nothing run on claude-3-haiku-20240307, the
 * cheapest priced Anthropic model, so the cheaper-model rule stays silent.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
const CHEAPEST = ["run", "--provider", "anthropic", "--model", "claude-3-haiku-20240307"];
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
});

afterEach(async () => {
  await core?.stop();
  core = undefined;
  await fake.stop();
  box.cleanup();
});

/** A real session; waits first so each session id (which carries the start second) is its own. */
async function session(args: string[], input: string): Promise<string> {
  if (box.recordFiles().length > 0) await Bun.sleep(1100);
  const before = new Set(box.recordFiles());
  const result = await box.run(args, input, env);
  expect(result.code).toBe(0);
  return basename(box.recordFiles().find((f) => !before.has(f))!, ".jsonl");
}

/** Three turns, each after the first reading from cache, small context, no tools. */
async function cleanSession(): Promise<string> {
  fake.script(
    { chunks: ["One."], usage: { input: 1000, output: 20, cacheWrite: 900 } },
    { chunks: ["Two."], usage: { input: 50, output: 20, cacheRead: 1900 } },
    { chunks: ["Three."], usage: { input: 50, output: 20, cacheRead: 1950 } },
  );
  return session(CHEAPEST, "one\ntwo\nthree\n");
}

const read = (id: string, path: string) => ({ toolUse: { id, name: "read", input: { path } } });
const figure = (s: any, name: string) => s.figures.find((f: any) => f.name === name)?.value;
const byRule = (body: any, rule: string) => body.suggestions.filter((s: any) => s.rule === rule);

test("a clean set of sessions gets no suggestions at all, and says there is nothing to suggest", async () => {
  const a = await cleanSession();
  const b = await cleanSession();
  core = await serve(box);

  const body = await core.json("/api/suggestions");

  expect(body.suggestions).toEqual([]);
  expect(body.sessions).toEqual([b, a]);
  expect(body.recent).toBe(20);
  expect(body.message).toContain("Nothing to suggest");
  // What was checked, so that nothing found means something.
  expect(body.rules.map((r: any) => r.rule)).toEqual(["repeated_cache_misses", "tool_results_fill_context", "context_near_limit", "cheaper_model"]);
  expect(body.rules[1].checks).toBe("tool results over 50% of the last turn's context");
  expect(body.rules[3].checks).toBe("a model of the same provider that would have cost under 50% as much, saving at least $0.10 a session");
}, 30_000);

test("repeated cache misses: a session with two turns after its first that read nothing from cache gets a suggestion; one miss does not", async () => {
  fake.script(
    { chunks: ["One."], usage: { input: 1000, output: 20, cacheWrite: 900 } },
    { chunks: ["Two."], usage: { input: 1950, output: 20 } },
    { chunks: ["Three."], usage: { input: 50, output: 20, cacheRead: 1950 } },
    { chunks: ["Four."], usage: { input: 2100, output: 20 } },
  );
  const missing = await session(CHEAPEST, "one\ntwo\nthree\nfour\n");
  fake.script(
    { chunks: ["One."], usage: { input: 1000, output: 20, cacheWrite: 900 } },
    { chunks: ["Two."], usage: { input: 1950, output: 20 } },
    { chunks: ["Three."], usage: { input: 50, output: 20, cacheRead: 1950 } },
  );
  await session(CHEAPEST, "one\ntwo\nthree\n");
  core = await serve(box);

  const body = await core.json("/api/suggestions");

  expect(body.suggestions).toHaveLength(1);
  const [s] = byRule(body, "repeated_cache_misses");
  expect(s.sessionIds).toEqual([missing]);
  expect(s.advice).toContain("cache");
  expect(figure(s, "turns_without_cache_reads")).toBe("2, 4");
  expect(figure(s, "turns_judged")).toBe(3);
}, 30_000);

test("tool results over half of the last turn's context get a suggestion; a small tool result does not", async () => {
  // Under 2,000 lines and under the cap, so the file is returned whole, not as an outline (milestone seven).
  await Bun.write(`${box.work}/big.txt`, "BIG FILE START\n" + "lorem ipsum dolor sit amet\n".repeat(1900));
  await Bun.write(`${box.work}/notes.txt`, "first line\nsecond line\n");
  fake.script(
    { chunks: ["Reading."], ...read("toolu_r1", "big.txt"), usage: { input: 1000, output: 20 } },
    { chunks: ["Read it."], usage: { input: 20000, output: 10 } },
  );
  const big = await session([...CHEAPEST, "--tool-output-cap", "100000"], "read big.txt\n");
  fake.script(
    { chunks: ["Reading."], ...read("toolu_r1", "notes.txt"), usage: { input: 1000, output: 20 } },
    { chunks: ["Read it."], usage: { input: 1200, output: 10 } },
  );
  await session(CHEAPEST, "read the notes\n");
  core = await serve(box);

  const body = await core.json("/api/suggestions");

  expect(body.suggestions).toHaveLength(1);
  const [s] = byRule(body, "tool_results_fill_context");
  expect(s.sessionIds).toEqual([big]);
  expect(s.advice).toContain("tool output cap");
  // The share is of the context usage report's last turn: 20,000 tokens, mostly the file.
  expect(figure(s, "turn")).toBe(1);
  expect(figure(s, "context_tokens")).toBe(20000);
  expect(figure(s, "tool_result_tokens")).toBeGreaterThan(10000);
  expect(figure(s, "tool_result_share")).toBeGreaterThan(0.5);
}, 30_000);

test("context above the configured warning share gets a suggestion to lower handoff.contextShare, naming its value; context below it does not", async () => {
  // claude-3-haiku-20240307's limit is 200,000 tokens; the default warning share is 80%.
  // The Handoff share is pinned at 80%, with auto-continue off: the defaults are 40% and on since milestone five (ticket 10).
  writeFileSync(join(box.home, "config.json"), JSON.stringify({ handoff: { contextShare: 0.8, autoContinue: false } }));
  fake.script({ chunks: ["Full."], usage: { input: 170000, output: 20 } });
  const full = await session(CHEAPEST, "fill\n");
  fake.script({ chunks: ["Roomy."], usage: { input: 150000, output: 20 } });
  const roomy = await session(CHEAPEST, "fill\n");
  core = await serve(box);

  const body = await core.json("/api/suggestions");

  expect(body.suggestions).toHaveLength(1);
  const [s] = byRule(body, "context_near_limit");
  expect(s.sessionIds).toEqual([full]);
  expect(s.advice).toContain("lower handoff.contextShare (now 80%)");
  expect(s.advice).toContain("new session");
  expect(figure(s, "turn")).toBe(1);
  expect(figure(s, "context_tokens")).toBe(170000);
  expect(figure(s, "context_limit")).toBe(200000);
  expect(figure(s, "share")).toBeCloseTo(0.85, 9);
  expect(figure(s, "warning_share")).toBe(0.8);
  await core.stop();

  // With the warning set at 70% in the config file, the roomier session trips it too; the advice names the configured handoff share.
  writeFileSync(join(box.home, "config.json"), JSON.stringify({ warnings: { contextShare: 0.7 }, handoff: { contextShare: 0.75 } }));
  core = await serve(box);
  const stricter = await core.json("/api/suggestions");
  expect(byRule(stricter, "context_near_limit").map((x: any) => x.sessionIds[0])).toEqual([roomy, full]);
  expect(figure(byRule(stricter, "context_near_limit")[0], "warning_share")).toBe(0.7);
  expect(byRule(stricter, "context_near_limit")[0].advice).toContain("lower handoff.contextShare (now 75%)");
  await core.stop();

  // With the automatic Handoff off, the advice says to set the share rather than lower it.
  writeFileSync(join(box.home, "config.json"), JSON.stringify({ handoff: { contextShare: null } }));
  core = await serve(box);
  const [off] = byRule(await core.json("/api/suggestions"), "context_near_limit");
  expect(off.advice).toContain("set handoff.contextShare (now off)");
}, 30_000);

/** A Sonnet session big enough that a cheaper model saves a material amount: $0.33 on Sonnet, $0.0275 on claude-3-haiku-20240307. */
async function expensiveSonnetSession(): Promise<string> {
  // Sonnet: 100,000 * $3 + 2,000 * $15 per million = $0.33. claude-3-haiku-20240307: 100,000 * $0.25 + 2,000 * $1.25 = $0.0275.
  fake.script({ chunks: ["Done."], usage: { input: 100000, output: 2000 } });
  return session(SONNET, "do it\n");
}

test("ordinary small sessions on a model that is not the cheapest get no cheaper-model suggestion: the saving is not material", async () => {
  // Each: 1,000 * $3 + 200 * $15 per million = $0.006 on Sonnet, $0.0005 on claude-3-haiku-20240307: under half, but saves well under the floor.
  for (let i = 0; i < 3; i++) {
    fake.script({ chunks: ["Done."], usage: { input: 1000, output: 200 } });
    await session(SONNET, "do it\n");
  }
  core = await serve(box);

  const body = await core.json("/api/suggestions");

  expect(body.sessions).toHaveLength(3);
  expect(body.suggestions).toEqual([]);
}, 30_000);

test("expensive sessions on one model that a priced model of the same provider would take for under half get one suggestion between them, with totals and the repricing notice; a session no cheaper model could have taken gets none", async () => {
  const first = await expensiveSonnetSession();
  const second = await expensiveSonnetSession();
  // 300,000 tokens of context: only the 1,000,000-token models could take it, and the others are dearer.
  fake.script({ chunks: ["Done."], usage: { input: 300000, output: 200 } });
  await session(["run", "--provider", "anthropic", "--model", "claude-sonnet-4-6"], "do it\n");
  core = await serve(box);

  const body = await core.json("/api/suggestions");

  expect(body.suggestions).toHaveLength(1);
  const [s] = byRule(body, "cheaper_model");
  expect(s.sessionIds).toEqual([second, first]);
  expect(s.advice).toContain("hand off to claude-3-haiku-20240307");
  expect(s.advice).toContain("a new session");
  expect(s.advice).toContain("not a switch");
  expect(s.notice).toContain("cannot tell whether claude-3-haiku-20240307 would have done the work as well");
  expect(figure(s, "model")).toBe("claude-sonnet-4-5");
  expect(figure(s, "cheaper_model")).toBe("claude-3-haiku-20240307");
  expect(figure(s, "sessions")).toBe(2);
  expect(figure(s, "cost")).toBe("$0.660000 (anthropic, USD)");
  expect(figure(s, "cheaper_cost")).toBe("$0.055000 (anthropic, USD)");
  expect(figure(s, "saving")).toBe("$0.605000 (anthropic, USD)");
  expect(figure(s, "cost_ratio")).toBeCloseTo(0.0275 / 0.33, 9);
}, 30_000);

test("repeated cache misses on requests too small to be cached get no suggestion", async () => {
  // Every request is under the smallest prompt a provider caches, so reading nothing from cache is expected.
  fake.script(
    { chunks: ["One."], usage: { input: 300, output: 20 } },
    { chunks: ["Two."], usage: { input: 400, output: 20 } },
    { chunks: ["Three."], usage: { input: 500, output: 20 } },
  );
  await session(CHEAPEST, "one\ntwo\nthree\n");
  core = await serve(box);

  const body = await core.json("/api/suggestions");

  expect(body.suggestions).toEqual([]);
}, 30_000);

test("the number of recent sessions is settable per request, and suggestions leave the records as they were", async () => {
  const oldest = await expensiveSonnetSession();
  const middle = await cleanSession();
  const newest = await cleanSession();
  const before = box.recordFiles().map((f) => readFileSync(f, "utf8"));
  core = await serve(box);

  const two = await core.json("/api/suggestions?recent=2");
  expect(two).toMatchObject({ recent: 2, sessions: [newest, middle], suggestions: [] });

  const three = await core.json("/api/suggestions?recent=3");
  expect(three.sessions).toEqual([newest, middle, oldest]);
  expect(three.suggestions.map((s: any) => [s.rule, s.sessionIds])).toEqual([["cheaper_model", [oldest]]]);

  for (const bad of ["0", "-1", "two", "1.5"]) {
    const response = await core.api(`/api/suggestions?recent=${bad}`);
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toContain("recent");
  }
  expect(box.recordFiles().map((f) => readFileSync(f, "utf8"))).toEqual(before);
}, 30_000);
