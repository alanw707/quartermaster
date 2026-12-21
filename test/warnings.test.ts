import { afterEach, beforeEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, type Sandbox } from "./harness.ts";

const KEY = "sk-ant-test-0000-not-a-real-key";
// claude-sonnet-4-5 in prices/anthropic.json: $3 input, $15 output, $0.30
// cached-read and $3.75 cache-write per million tokens; 200,000-token limit.
const RUN = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5", "--permissions", "ask"];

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

const writeConfig = (config: unknown) => writeFileSync(join(box.home, "config.json"), JSON.stringify(config));
const warningEvents = () => box.records()[0]!.filter((e) => e.type === "warning") as any[];

// ------------------------------------------------------------ cost warning

test("a turn that costs more than the threshold set in the config file is warned about, and the session carries on", async () => {
  writeConfig({ warnings: { turnCost: { USD: 0.01 } } });
  fake.script(
    // (1000*3 + 200*15) / 1,000,000 = 0.006: under the threshold.
    { chunks: ["Cheap."], usage: { input: 1000, output: 200 } },
    // (4000*3 + 200*15) / 1,000,000 = 0.015: over it.
    { chunks: ["Dear."], usage: { input: 4000, output: 200 } },
    { chunks: ["Still going."], usage: { input: 1000, output: 200 } },
  );

  const result = await box.run(RUN, "one\ntwo\nthree\n", env);

  expect(result.code).toBe(0);
  expect(result.stdout).toContain("Still going.");
  expect(result.stderr).toContain("warning: turn 2 cost $0.015000 (anthropic, USD), over the per-turn threshold of $0.01\n");
  expect(result.stderr).not.toContain("warning: turn 1 cost");
  expect(result.stderr).not.toContain("warning: turn 3 cost");
  // The warning comes after the turn's usage lines.
  expect(result.stderr.indexOf("warning: turn 2 cost")).toBeGreaterThan(result.stderr.indexOf("turn 2 cost: $0.015000"));

  const costWarnings = warningEvents().filter((w) => w.kind === "turn_cost");
  expect(costWarnings).toHaveLength(1);
  expect(costWarnings[0]).toMatchObject({
    kind: "turn_cost",
    turn: 2,
    cost: { provider: "anthropic", unit: "USD", amount: 0.015 },
    threshold: 0.01,
  });
});

test("without a config file a turn over the default of $0.50 is warned about", async () => {
  fake.script(
    // (100000*3 + 1000*15) / 1,000,000 = 0.315: under.
    { chunks: ["A."], usage: { input: 100_000, output: 1000 } },
    // (100000*3 + 100000*3.75) / 1,000,000 = 0.675: over.
    { chunks: ["B."], usage: { input: 100_000, output: 0, cacheWrite: 100_000, cacheRead: 1 } },
  );

  const result = await box.run(RUN, "one\ntwo\n", env);

  expect(result.stderr).not.toContain("warning: turn 1 cost");
  expect(result.stderr).toContain("warning: turn 2 cost $0.675000 (anthropic, USD), over the per-turn threshold of $0.50\n");
});

// --------------------------------------------------------- context warning

test("a context past the share set in the config file is warned about", async () => {
  // The automatic Handoff is kept out of the way: its default share is under these turns. No cap, so a share is of the model's limit.
  writeConfig({ contextCap: 1, warnings: { contextShare: 0.5 }, handoff: { contextShare: 0.8, autoContinue: false } });
  fake.script(
    { chunks: ["A."], usage: { input: 90_000, output: 1000 } },
    { chunks: ["B."], usage: { input: 10_000, output: 1000, cacheRead: 90_000 } },
  );

  const result = await box.run(RUN, "one\ntwo\n", env);

  expect(result.code).toBe(0);
  // 91,000 of 200,000 is 45.5%: under. 101,000 is 50.5%: over.
  expect(result.stderr).not.toContain("warning: turn 1 context");
  expect(result.stderr).toContain(
    "warning: turn 2 context is 101,000 of 200,000 tokens (50.5%), past the 50% threshold. Time to wrap up this session.\n",
  );
  const [warning] = warningEvents().filter((w) => w.kind === "context_share");
  expect(warning).toMatchObject({ kind: "context_share", turn: 2, context: { tokens: 101_000, limit: 200_000 }, threshold: 0.5 });
});

test("with no warnings in the config file the context warning starts past 80% of the capped window, 90% of the limit", async () => {
  // Only the automatic Handoff is set, to stay out of the way, so the turns stay in one session.
  writeConfig({ handoff: { contextShare: 0.95, autoContinue: false } });
  fake.script(
    { chunks: ["A."], usage: { input: 140_000, output: 1000 } },
    { chunks: ["B."], usage: { input: 10_000, output: 1000, cacheRead: 141_000 } },
  );

  const result = await box.run(RUN, "one\ntwo\n", env);

  // The cap is 180,000 tokens, and 80% of it is 144,000. 141,000 is under; 152,000 is over.
  expect(result.stderr).not.toContain("warning: turn 1 context");
  expect(result.stderr).toContain("warning: turn 2 context is 152,000 of 200,000 tokens (76.0%; 84.4% of the 180,000-token cap), past the 80% threshold.");
});

test("a warning can be turned off in the config file", async () => {
  writeConfig({ warnings: { turnCost: {}, contextShare: null } });
  fake.script({ chunks: ["A."], usage: { input: 190_000, output: 1000 } });

  const result = await box.run(RUN, "one\n", env);

  expect(result.code).toBe(0);
  expect(result.stderr).not.toContain("warning:");
});

test("a config file that cannot be read stops the session before it starts, naming the file", async () => {
  writeFileSync(join(box.home, "config.json"), "{ not json");

  const result = await box.run(RUN, "one\n", env);

  expect(result.code).not.toBe(0);
  expect(result.stderr).toContain("config.json");
  expect(fake.requests).toHaveLength(0);
});

test("a threshold of the wrong kind is refused with a message that says what is expected", async () => {
  writeConfig({ warnings: { contextShare: 80 } });

  const result = await box.run(RUN, "one\n", env);

  expect(result.code).not.toBe(0);
  expect(result.stderr).toContain("contextShare");
  expect(fake.requests).toHaveLength(0);
});

// ------------------------------------------------------- cache-stable prefix

/** A request's content part with the provider's cache marker removed. */
function withoutMarker(message: any): any {
  if (!Array.isArray(message.content)) return message;
  return { ...message, content: message.content.map(({ cache_control, ...part }: any) => part) };
}

test("each request repeats the request before it byte for byte, up to where new content is added", async () => {
  writeFileSync(join(box.work, "notes.txt"), "some notes");
  fake.script(
    { chunks: ["First."] },
    { chunks: [], toolUse: { name: "read", input: { path: "notes.txt" } } },
    { chunks: ["Read it."] },
    { chunks: ["Third."] },
  );

  const result = await box.run(RUN, "first question\nread the notes\nthird question\n", env);
  expect(result.code).toBe(0);
  expect(fake.requests).toHaveLength(4);

  const texts = fake.requests.map((r) => new TextDecoder().decode(r.bytes));
  // Each body is plain JSON, so the parsed pieces below are the bytes sent.
  for (const [i, text] of texts.entries()) expect(JSON.stringify(fake.requests[i]!.json)).toBe(text);

  for (let i = 1; i < fake.requests.length; i++) {
    const before = fake.requests[i - 1]!.json;
    const after = fake.requests[i]!.json;
    // The provider caches tools, then system, then messages. Tools, system,
    // model and settings are the same bytes in every request.
    const { messages: m0, ...rest0 } = before;
    const { messages: m1, ...rest1 } = after;
    expect(JSON.stringify(rest1)).toBe(JSON.stringify(rest0));
    expect(m1.length).toBeGreaterThan(m0.length);
    // Every earlier message is sent again unchanged. The newest message of the
    // earlier request differs only by the cache marker, which moves on.
    for (let k = 0; k < m0.length - 1; k++) expect(JSON.stringify(m1[k])).toBe(JSON.stringify(m0[k]));
    const k = m0.length - 1;
    expect(JSON.stringify(m1[k])).toBe(JSON.stringify(withoutMarker(m0[k])));
  }
});

test("cache markers sit on the last tool, the system prompt and the newest message of every request", async () => {
  fake.script({ chunks: ["First."] }, { chunks: ["Second."] });

  await box.run(RUN, "first question\nsecond question\n", env);

  const ephemeral = { type: "ephemeral" };
  for (const { json, bytes } of fake.requests) {
    // The provider allows at most four markers in a request.
    expect(new TextDecoder().decode(bytes).split('"cache_control"').length - 1).toBe(3);
    expect(json.tools.at(-1).cache_control).toEqual(ephemeral);
    expect(json.system.at(-1).cache_control).toEqual(ephemeral);
    expect(json.messages.at(-1).content.at(-1).cache_control).toEqual(ephemeral);
  }
});

// ---------------------------------------------------------- no-cache notice

test("a turn after the first with no cached-read tokens is pointed out", async () => {
  fake.script(
    { chunks: ["A."], usage: { input: 2000, output: 10, cacheWrite: 1500 } },
    { chunks: ["B."], usage: { input: 2000, output: 10, cacheRead: 1500 } },
    { chunks: ["C."], usage: { input: 2000, output: 10 } },
  );

  const result = await box.run(RUN, "one\ntwo\nthree\n", env);

  expect(result.code).toBe(0);
  // The first turn has nothing to read from the cache, so it gets no notice.
  expect(result.stderr).not.toContain("notice: turn 1");
  expect(result.stderr).not.toContain("notice: turn 2");
  expect(result.stderr).toContain(
    "notice: turn 3 got no cache benefit (0 cached-read tokens). The request prefix was unchanged, so the cache may have expired or the prefix may be shorter than the model will cache.\n",
  );
  const notices = warningEvents().filter((w) => w.kind === "no_cache");
  expect(notices).toHaveLength(1);
  expect(notices[0]).toMatchObject({ kind: "no_cache", turn: 3, prefixChange: null });
});

test("a turn counted locally gets no cache notice, since the provider reported nothing to judge by", async () => {
  fake.script({ chunks: ["A."] }, { chunks: ["B."], usage: null });

  const result = await box.run(RUN, "one\ntwo\n", env);

  expect(result.stderr).not.toContain("notice: turn 2");
});
