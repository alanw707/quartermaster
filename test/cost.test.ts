import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, type Sandbox } from "./harness.ts";

const KEY = "sk-ant-test-0000-not-a-real-key";
// claude-sonnet-4-5 in prices/anthropic.json: $3 input, $15 output, $0.30
// cached-read and $3.75 cache-write per million tokens; 200,000-token limit.
const RUN = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"];

let fake: FakeProvider;
let box: Sandbox;
let env: Record<string, string>;

beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  env = { QM_ANTHROPIC_BASE_URL: fake.url };
  await box.run(["login", "anthropic"], KEY + "\n");
});

afterEach(async () => {
  await fake.stop();
  box.cleanup();
});

const usageEvents = () => box.records()[0]!.filter((e) => e.type === "turn_usage") as any[];

test("each turn prints its tokens, its cost in dollars, the session total and the context share", async () => {
  fake.script(
    { chunks: ["One."], usage: { input: 1000, output: 200, cacheRead: 5100, cacheWrite: 300 } },
    { chunks: ["Two."], usage: { input: 2000, output: 120 } },
  );

  const result = await box.run(RUN, "alpha\nbeta\n", env);

  expect(result.code).toBe(0);
  // (1000*3 + 200*15 + 5100*0.3 + 300*3.75) / 1,000,000 = 0.008655
  expect(result.stderr).toContain("turn 1 tokens: 1,000 input, 200 output, 5,100 cached-read, 300 cache-write\n");
  expect(result.stderr).toContain("turn 1 cost: $0.008655 (anthropic, USD)\n");
  expect(result.stderr).toContain("session cost: $0.008655 (anthropic, USD) over 1 turn\n");
  expect(result.stderr).toContain("context: 6,600 of 200,000 tokens (3.3%)\n");
  // (2000*3 + 120*15) / 1,000,000 = 0.0078
  expect(result.stderr).toContain("turn 2 tokens: 2,000 input, 120 output, 0 cached-read, 0 cache-write\n");
  expect(result.stderr).toContain("turn 2 cost: $0.007800 (anthropic, USD)\n");
  expect(result.stderr).toContain("session cost: $0.016455 (anthropic, USD) over 2 turns\n");
  expect(result.stderr).toContain("context: 2,120 of 200,000 tokens (1.1%)\n");
  // Replies stay alone on stdout.
  expect(result.stdout).not.toContain("tokens");
  expect(result.stdout).not.toContain("$");
});

test("usage is written to the session record with the price applied, so cost can be recomputed from it", async () => {
  fake.script({ chunks: ["One."], usage: { input: 1000, output: 200, cacheRead: 5100, cacheWrite: 300 } });

  await box.run(RUN, "alpha\n", env);

  const [turn] = usageEvents();
  expect(turn.turn).toBe(1);
  expect(turn.provider).toBe("anthropic");
  expect(turn.model).toBe("claude-sonnet-4-5");
  expect(turn.requests).toBe(1);
  expect(turn.countedLocally).toBe(false);
  expect(turn.tokens).toEqual({ input: 1000, output: 200, cacheRead: 5100, cacheWrite: 300 });
  expect(turn.price).toEqual({ unit: "USD", perTokens: 1_000_000, input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 });
  expect(turn.cost).toEqual({ provider: "anthropic", unit: "USD", amount: 0.008655 });
  expect(turn.context).toEqual({ tokens: 6600, limit: 200_000 });

  const { tokens, price } = turn;
  const recomputed =
    (tokens.input * price.input + tokens.output * price.output + tokens.cacheRead * price.cacheRead + tokens.cacheWrite * price.cacheWrite) /
    price.perTokens;
  expect(recomputed).toBeCloseTo(turn.cost.amount, 12);
});

test.each(["2027-5-17", "2027-02-30"])("a malformed rate date %s cannot silently change billing", async from => {
  mkdirSync(join(box.home, "prices"), { recursive: true });
  writeFileSync(join(box.home, "prices", "anthropic.json"), JSON.stringify({
    models: { "claude-sonnet-4-5": { nextRate: { from } } },
  }));
  const result = await box.run(RUN, "alpha\n", env);
  expect(result.stderr).toContain("Invalid nextRate.from");
});

test("a price changed in the Quartermaster home folder changes the printed cost", async () => {
  mkdirSync(join(box.home, "prices"), { recursive: true });
  writeFileSync(
    join(box.home, "prices", "anthropic.json"),
    JSON.stringify({
      provider: "anthropic",
      unit: "USD",
      perTokens: 1_000_000,
      models: { "claude-sonnet-4-5": { input: 10, output: 20, cacheRead: 1, cacheWrite: 2, contextLimit: 50_000 } },
    }),
  );
  fake.script({ chunks: ["One."], usage: { input: 1000, output: 200, cacheRead: 5100, cacheWrite: 300 } });

  const result = await box.run(RUN, "alpha\n", env);

  // (1000*10 + 200*20 + 5100*1 + 300*2) / 1,000,000 = 0.0197
  expect(result.stderr).toContain("turn 1 cost: $0.019700 (anthropic, USD)\n");
  expect(result.stderr).toContain("context: 6,600 of 50,000 tokens (13.2%)\n");
});

test("a model missing from the price table prints its tokens and says the price is unknown", async () => {
  fake.script({ chunks: ["One."], usage: { input: 1000, output: 200 } });

  const result = await box.run(["run", "--provider", "anthropic", "--model", "claude-not-in-the-table"], "alpha\n", env);

  expect(result.code).toBe(0);
  expect(result.stderr).toContain("turn 1 tokens: 1,000 input, 200 output, 0 cached-read, 0 cache-write\n");
  expect(result.stderr).toContain("turn 1 cost: unknown (no price for claude-not-in-the-table, anthropic)\n");
  expect(result.stderr).toContain("session cost: unknown (1 turn at an unknown price, anthropic) over 1 turn\n");
  expect(result.stderr).toContain("context: 1,200 tokens (limit unknown for claude-not-in-the-table)\n");
  expect(result.stderr).not.toContain("$");

  const [turn] = usageEvents();
  expect(turn.price).toBeNull();
  expect(turn.cost).toBeNull();
  expect(turn.context).toEqual({ tokens: 1200, limit: null });
});

test("a response with no usage is counted locally and every figure from it is marked", async () => {
  fake.script({ chunks: ["Hi.", " Bye."], usage: null }, { chunks: ["Two."], usage: { input: 2000, output: 120 } });

  const result = await box.run(RUN, "hello there\nbeta\n", env);

  // The local count is one token per four characters, rounded up.
  // The fixed part of a request is the system prompt plus the tool definitions.
  const tools = JSON.stringify(box.records()[0]![0]!.tools).length;
  const input = Math.ceil((String(box.records()[0]![0]!.systemPrompt).length + tools + "hello there".length) / 4);
  const output = Math.ceil("Hi. Bye.".length / 4);
  const cost = (input * 3 + output * 15) / 1_000_000;
  const context = input + output;
  expect(result.code).toBe(0);
  expect(result.stderr).toContain(`turn 1 tokens: ${input.toLocaleString("en-US")} input, ${output} output, 0 cached-read, 0 cache-write (counted locally)\n`);
  expect(result.stderr).toContain(`turn 1 cost: $${cost.toFixed(6)} (anthropic, USD, counted locally)\n`);
  expect(result.stderr).toContain(`session cost: $${cost.toFixed(6)} (anthropic, USD, counted locally) over 1 turn\n`);
  expect(result.stderr).toContain(`context: ${context.toLocaleString("en-US")} of 200,000 tokens (${(context / 2000).toFixed(1)}%, counted locally)\n`);

  // The second turn has real usage, so only the session total stays marked.
  expect(result.stderr).toContain("turn 2 tokens: 2,000 input, 120 output, 0 cached-read, 0 cache-write\n");
  expect(result.stderr).toContain("turn 2 cost: $0.007800 (anthropic, USD)\n");
  expect(result.stderr).toContain(`session cost: $${(cost + 0.0078).toFixed(6)} (anthropic, USD, counted locally) over 2 turns\n`);
  expect(result.stderr).toContain("context: 2,120 of 200,000 tokens (1.1%)\n");

  const [first, second] = usageEvents();
  expect(first.countedLocally).toBe(true);
  expect(first.tokens).toEqual({ input, output, cacheRead: 0, cacheWrite: 0 });
  expect(second.countedLocally).toBe(false);
});

test("a turn whose request failed prints no made-up tokens and adds nothing to the session total", async () => {
  // Nothing is scripted, so the fake rejects the request.
  const result = await box.run(RUN, "alpha\n", env);

  expect(result.stderr).toContain("the provider request failed");
  expect(result.stderr).toContain("turn 1 tokens: 0 input, 0 output, 0 cached-read, 0 cache-write\n");
  expect(result.stderr).toContain("turn 1 cost: none (no response)\n");
  expect(result.stderr).toContain("session cost: no usage over 1 turn");
  expect(result.stderr).not.toContain("counted locally");
});
