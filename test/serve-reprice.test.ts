import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { failure, startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * Repricing through `qm serve`: a past session's recorded tokens run through
 * another model's price table. Records are made by real `qm run` sessions
 * against the fake Anthropic provider; expected figures are worked out by
 * hand from the price tables in prices/.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
// claude-sonnet-4-5: $3 input, $15 output, $0.30 cached-read, $3.75 cache-write per million.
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

async function session(args: string[], input: string): Promise<string> {
  const before = new Set(box.recordFiles());
  const result = await box.run(args, input, env);
  expect(result.code).toBe(0);
  return basename(box.recordFiles().find((f) => !before.has(f))!, ".jsonl");
}

/** Two turns on Sonnet: $0.008655 and $0.0078. */
async function twoTurnSession(): Promise<string> {
  fake.script(
    { chunks: ["One."], usage: { input: 1000, output: 200, cacheRead: 5100, cacheWrite: 300 } },
    { chunks: ["Two."], usage: { input: 2000, output: 120 } },
  );
  return session(SONNET, "alpha\nbeta\n");
}

const reprice = (id: string, provider: string, model: string) =>
  `/api/sessions/${id}/reprice?provider=${encodeURIComponent(provider)}&model=${encodeURIComponent(model)}`;

test("an Anthropic session repriced to another Anthropic model, per turn and in total, beside its own cost", async () => {
  const id = await twoTurnSession();
  core = await serve(box);

  // claude-3-5-haiku-20241022: $0.80 input, $4 output, $0.08 cached-read, $1 cache-write per million.
  const body = await core.json(reprice(id, "anthropic", "claude-3-5-haiku-20241022"));

  expect(body.session).toMatchObject({ id, provider: "anthropic", model: "claude-sonnet-4-5" });
  expect(body.target).toMatchObject({ provider: "anthropic", model: "claude-3-5-haiku-20241022", unit: "USD", contextLimit: 200000 });
  expect(body.turns).toHaveLength(2);
  // 1000*0.8 + 200*4 + 5100*0.08 + 300*1 = 2308 per million.
  expect(body.turns[0]).toMatchObject({ turn: 1, costText: "$0.002308 (anthropic, USD)", own: { costText: "$0.008655 (anthropic, USD)" } });
  expect(body.turns[0].cost.amount).toBeCloseTo(0.002308, 9);
  // 2000*0.8 + 120*4 = 2080 per million.
  expect(body.turns[1]).toMatchObject({ turn: 2, costText: "$0.002080 (anthropic, USD)", own: { costText: "$0.007800 (anthropic, USD)" } });
  expect(body.total).toMatchObject({ costText: "$0.004388 (anthropic, USD)", own: { costText: "$0.016455 (anthropic, USD)" } });
  expect(body.total.cost).toMatchObject({ provider: "anthropic", unit: "USD" });
  expect(body.total.cost.amount).toBeCloseTo(0.004388, 9);
  expect(body.notice).toContain("cannot tell whether claude-3-5-haiku-20241022 would have done the work as well");
}, 30_000);

test("repriced to Copilot, the cost is in credits and in dollars", async () => {
  const id = await twoTurnSession();
  core = await serve(box);

  // Copilot's claude-haiku-4.5: 100 input, 500 output, 10 cached-read, 125 cache-write credits per million; a credit is $0.01.
  const body = await core.json(reprice(id, "copilot", "claude-haiku-4.5"));

  expect(body.target).toMatchObject({ provider: "copilot", model: "claude-haiku-4.5", unit: "credits", alsoIn: ["USD"], notional: false });
  // 1000*100 + 200*500 + 5100*10 + 300*125 = 288,500 per million.
  expect(body.turns[0].costText).toBe("0.288500 (copilot, credits) = $0.002885 (copilot, USD)");
  // 2000*100 + 120*500 = 260,000 per million.
  expect(body.turns[1].costText).toBe("0.260000 (copilot, credits) = $0.002600 (copilot, USD)");
  expect(body.total.costText).toBe("0.548500 (copilot, credits) = $0.005485 (copilot, USD)");
  expect(body.total.own.costText).toBe("$0.016455 (anthropic, USD)");
  // Copilot's table gives no context limits, so no turn is checked and the page is told so.
  expect(body.target.contextLimit).toBeNull();
  expect(body.notes.join("\n")).toContain("no context limit for claude-haiku-4.5");
}, 30_000);

test("repriced to Codex, the cost stays notional", async () => {
  const id = await twoTurnSession();
  core = await serve(box);

  // codex gpt-5.1: 1.25 input, 10 output, 0.125 cached-read, 0 cache-write USD per million, notional.
  const body = await core.json(reprice(id, "codex", "gpt-5.1"));

  expect(body.target).toMatchObject({ provider: "codex", unit: "USD", notional: true, contextLimit: 272000 });
  // 1000*1.25 + 200*10 + 5100*0.125 = 3,887.5 per million.
  expect(body.turns[0].costText).toEndWith(" (codex, USD, notional)");
  expect(body.turns[0].cost).toMatchObject({ provider: "codex", unit: "USD", notional: true });
  expect(body.turns[0].cost.amount).toBeCloseTo(0.0038875, 9);
  // + 2000*1.25 + 120*10 = 3,700.
  expect(body.total.cost.notional).toBe(true);
  expect(body.total.cost.amount).toBeCloseTo(0.0075875, 9);
  expect(body.notes.join("\n")).toContain("notional");
}, 30_000);

test("a target with no price is refused, saying so", async () => {
  const id = await twoTurnSession();
  core = await serve(box);

  for (const [provider, model] of [["codex", "gpt-5.3-codex-spark"], ["anthropic", "claude-not-in-the-table"], ["nobody", "x"]]) {
    const response = await core.api(reprice(id, provider!, model!));
    expect(response.status).toBe(422);
    const body = (await response.json()) as { error: string };
    expect(body.error).toContain(model!);
    expect(body.error).toContain("cannot be repriced");
  }
  const missing = await core.api(`/api/sessions/${id}/reprice?provider=anthropic`);
  expect(missing.status).toBe(400);
}, 30_000);

test("a turn whose context exceeded the target's limit is flagged, and a turn with no response is not priced", async () => {
  fake.script(
    { chunks: ["Small."], usage: { input: 1000, output: 100 } },
    { chunks: ["Huge."], usage: { input: 210000, output: 100 } },
    failure({ status: 400, errorType: "invalid_request_error", errorMessage: "rejected" }),
  );
  // Past the window, the automatic Handoff would draft after turn 2 and take the third reply.
  writeFileSync(join(box.home, "config.json"), JSON.stringify({ handoff: { contextShare: null } }));
  const id = await session(SONNET, "small\nhuge\nrejected\n");
  core = await serve(box);

  const body = await core.json(reprice(id, "anthropic", "claude-3-5-haiku-20241022"));

  expect(body.turns.map((t: any) => t.overLimit)).toEqual([false, true, false]);
  expect(body.overLimit).toEqual([2]);
  expect(body.notes.join("\n")).toContain("turn 2 used more context than claude-3-5-haiku-20241022's limit of 200,000 tokens");
  expect(body.turns[2]).toMatchObject({ turn: 3, responded: false, cost: null, costText: "none (no response)", own: { cost: null, costText: "none (no response)" } });
  // 1000*0.8 + 100*4 + 210000*0.8 + 100*4 = 169,600 per million; the rejected turn adds nothing.
  expect(body.total.cost.amount).toBeCloseTo(0.1696, 9);
}, 30_000);

test("repricing writes nothing to the record", async () => {
  const id = await twoTurnSession();
  const file = box.recordFiles().find((f) => f.includes(id))!;
  const before = readFileSync(file);
  const modified = statSync(file).mtimeMs;
  core = await serve(box);

  await core.json(reprice(id, "copilot", "claude-sonnet-4.6"));
  await core.json(reprice(id, "codex", "gpt-5.5"));
  await core.api(reprice(id, "anthropic", "claude-not-in-the-table"));

  expect(readFileSync(file).equals(before)).toBe(true);
  expect(statSync(file).mtimeMs).toBe(modified);
  expect(box.recordFiles()).toHaveLength(1);
}, 30_000);

test("the priced models of every provider's table, with the user's overrides applied", async () => {
  mkdirSync(join(box.home, "prices"), { recursive: true });
  writeFileSync(
    join(box.home, "prices", "copilot.json"),
    JSON.stringify({ models: { "my-model": { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, contextLimit: 64000 }, "claude-sonnet-4": {} } }),
  );
  core = await serve(box);

  const body = await core.json("/api/prices");

  const providers = body.providers.map((p: any) => p.provider);
  expect(providers).toEqual(expect.arrayContaining(["anthropic", "copilot", "codex"]));
  const copilot = body.providers.find((p: any) => p.provider === "copilot");
  expect(copilot).toMatchObject({ unit: "credits", alsoIn: ["USD"], notional: false });
  const names = copilot.models.map((m: any) => m.model);
  expect(names).toContain("claude-haiku-4.5");
  expect(copilot.models).toContainEqual({ model: "my-model", contextLimit: 64000 });
  // An override with no prices leaves the model unpriced, so it cannot be a target.
  expect(names).not.toContain("claude-sonnet-4");
  const codex = body.providers.find((p: any) => p.provider === "codex");
  expect(codex.notional).toBe(true);
  expect(codex.models.map((m: any) => m.model)).not.toContain("gpt-5.3-codex-spark");
  expect(codex.models).toContainEqual({ model: "gpt-5.1", contextLimit: 272000 });
}, 30_000);
