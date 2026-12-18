import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { eventually, sandbox, type Sandbox } from "./harness.ts";

const KEY = "sk-ant-test-0000-not-a-real-key";
const RUN = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"];

let fake: FakeProvider;
let box: Sandbox;
let env: Record<string, string>;

beforeEach(() => {
  fake = startFakeProvider();
  box = sandbox();
  env = { QM_ANTHROPIC_BASE_URL: fake.url };
});

afterEach(async () => {
  await fake.stop();
  box.cleanup();
});

test("login stores the API key in the credential store", async () => {
  const result = await box.run(["login", "anthropic"], KEY + "\n");
  expect(result.code).toBe(0);
  expect(result.stdout).not.toContain(KEY);
  expect(readFileSync(join(box.home, "credentials.json"), "utf8")).toContain(KEY);
});

test("run refuses to start without credentials and says how to fix it", async () => {
  const result = await box.run(RUN, "hello\n", env);
  expect(result.code).toBe(1);
  expect(result.stderr).toContain("qm login anthropic");
  expect(fake.requests).toHaveLength(0);
});

test("a session of two turns prints each reply and sends the key and history", async () => {
  await box.run(["login", "anthropic"], KEY + "\n");
  fake.script({ chunks: ["Hello ", "there."] }, { chunks: ["Second ", "reply."] });

  const result = await box.run(RUN, "first question\nsecond question\n", env);

  expect(result.code).toBe(0);
  expect(result.stdout).toContain("Hello there.");
  expect(result.stdout).toContain("Second reply.");

  expect(fake.requests).toHaveLength(2);
  const [first, second] = fake.requests;
  expect(first!.path).toBe("/v1/messages");
  expect(first!.headers["x-api-key"]).toBe(KEY);
  expect(first!.json.model).toBe("claude-sonnet-4-5");
  expect(first!.json.stream).toBe(true);
  expect(JSON.stringify(second!.json.messages)).toContain("first question");
  expect(JSON.stringify(second!.json.messages)).toContain("Hello there.");
  expect(JSON.stringify(second!.json.messages)).toContain("second question");
});

test("the session writes one append-only record with every event in order", async () => {
  await box.run(["login", "anthropic"], KEY + "\n");
  fake.script({ chunks: ["One."], usage: { input: 42, output: 7 } }, { chunks: ["Two."] });

  await box.run(RUN, "alpha\nbeta\n", env);

  const records = box.records();
  expect(records).toHaveLength(1);
  const events = records[0]!;
  // Requests and their blocks are covered in requests.test.ts, warnings in warnings.test.ts.
  const exchanged = events.filter((e) => e.type !== "block" && e.type !== "request" && e.type !== "warning");
  expect(exchanged.map((e) => e.type)).toEqual([
    "session_start",
    // The folder as the session found it (milestone eight): right after session_start, a new session not started from a Handoff.
    "workspace",
    "user_message",
    "assistant_message",
    "turn_usage",
    "user_message",
    "assistant_message",
    "turn_usage",
    "session_end",
  ]);
  expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i));

  const start = events[0] as any;
  expect(start.provider).toBe("anthropic");
  expect(start.model).toBe("claude-sonnet-4-5");
  expect(start.cwd.toLowerCase()).toContain("work");

  const reply = exchanged[3] as any;
  expect(reply.message.content[0].text).toBe("One.");
  expect(reply.message.usage.input).toBe(42);
  expect(reply.message.usage.output).toBe(7);
});

test("the reply is printed while it streams, before the provider has finished", async () => {
  await box.run(["login", "anthropic"], KEY + "\n");
  fake.script({ chunks: ["Early ", "late."], holdLast: true });

  const child = box.spawn(RUN, env);
  child.stdin.write("go\n");
  child.stdin.flush();

  let seen = "";
  const decoder = new TextDecoder();
  const reader = child.stdout.getReader();
  while (!seen.includes("Early")) {
    const { value, done } = await reader.read();
    if (done) break;
    seen += decoder.decode(value);
  }
  expect(seen).toContain("Early");
  expect(seen).not.toContain("late.");
  expect(fake.lastChunkSent()).toBe(false);

  fake.release();
  child.stdin.end();
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    seen += decoder.decode(value);
  }
  expect(await child.exited).toBe(0);
  expect(seen).toContain("Early late.");
});

test("a provider error is reported and recorded, and the session carries on", async () => {
  await box.run(["login", "anthropic"], KEY + "\n");
  // Nothing scripted for the first turn, so the fake rejects it.
  const child = box.spawn(RUN, env);
  child.stdin.write("first\n");
  child.stdin.flush();
  // The failed reply recorded: a script given before then could answer the first message instead.
  await eventually("the failed reply to be recorded", () => box.records()[0]?.some((e) => e.type === "assistant_message"));
  fake.script({ chunks: ["Recovered."] });
  child.stdin.write("second\n");
  child.stdin.end();
  const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  await child.exited;

  expect(stderr).toContain("the provider request failed");
  expect(stdout).toContain("Recovered.");
  const failed = box.records()[0]!.find((e) => e.type === "assistant_message") as any;
  expect(failed.message.stopReason).toBe("error");
});
