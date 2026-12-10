import { afterEach, beforeEach, expect, test } from "bun:test";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, type Sandbox } from "./harness.ts";

// `qm run` (ticket 05): a line typed during a turn is queued as a steer.
// Steering reads stdin only at a terminal; QM_TEST_STEERING stands in for one (src/steer-input.ts).

const KEY = "sk-ant-test-0000-not-a-real-key";
const RUN = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"];

let fake: FakeProvider;
let box: Sandbox;

beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  await box.run(["login", "anthropic"], KEY + "\n");
});

afterEach(async () => {
  fake.release();
  await fake.stop();
  box.cleanup();
});

async function until(read: () => string, wanted: string, timeoutMs = 15_000) {
  const start = Date.now();
  while (!read().includes(wanted)) {
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for "${wanted}":\n${read()}`);
    await Bun.sleep(20);
  }
}

function collect(stream: ReadableStream<Uint8Array>) {
  let text = "";
  const decoder = new TextDecoder();
  const done = (async () => {
    for await (const chunk of stream) text += decoder.decode(chunk, { stream: true });
  })();
  return { read: () => text, done };
}

test("a line typed while a reply streams is queued as a steer and sent in the next request", async () => {
  fake.script({ chunks: ["Working ", "on it."], holdLast: true }, { chunks: ["Steered."] });
  const child = box.spawn(RUN, { QM_ANTHROPIC_BASE_URL: fake.url, QM_TEST_STEERING: "1" });
  const out = collect(child.stdout);
  const err = collect(child.stderr);

  child.stdin.write("start\n");
  child.stdin.flush();
  await until(out.read, "Working");
  child.stdin.write("look in src instead\n");
  child.stdin.flush();
  await until(err.read, "queued");
  // Queued only: not in the record until the loop takes it.
  expect(JSON.stringify(box.records()[0])).not.toContain("look in src instead");
  fake.release();
  await until(out.read, "Steered.");
  child.stdin.end();
  expect(await child.exited).toBe(0);
  await Promise.all([out.done, err.done]);

  expect(fake.requests).toHaveLength(2);
  expect(JSON.stringify(fake.requests[1]!.json.messages.at(-1))).toContain("look in src instead");
  expect(err.read()).toContain("qm: steering: look in src instead");
  const users = (box.records()[0] as any[]).filter((e) => e.type === "user_message");
  expect(users.map((e) => e.delivery)).toEqual([undefined, "steer"]);
});

test("without a terminal, piped lines stay one per turn", async () => {
  fake.script({ chunks: ["One."] }, { chunks: ["Two."] });
  const result = await box.run(RUN, "first\nsecond\n", { QM_ANTHROPIC_BASE_URL: fake.url });
  expect(result.code).toBe(0);
  expect(fake.requests).toHaveLength(2);
  const users = (box.records()[0] as any[]).filter((e) => e.type === "user_message");
  expect(users.map((e) => e.delivery)).toEqual([undefined, undefined]);
});
