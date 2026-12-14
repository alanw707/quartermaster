import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, type Sandbox } from "./harness.ts";
import { RequestLog, sha256 as requestSha256 } from "../src/requests.ts";

const KEY = "sk-ant-test-0000-not-a-real-key";
const RUN = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"];
const TURNS = ["first question", 'a "quoted" héllo — ünïcode \\ line', "third question", "fourth question"];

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

const sha256 = (bytes: Uint8Array | string) => "sha256:" + createHash("sha256").update(bytes).digest("hex");

/** Run a session of several turns and return its id. */
async function severalTurns(): Promise<string> {
  await box.run(["login", "anthropic"], KEY + "\n");
  fake.script(...TURNS.map((_, i) => ({ chunks: [`Reply ${i + 1} `, "ends."] })));
  const result = await box.run(RUN, TURNS.join("\n") + "\n", env);
  expect(result.code).toBe(0);
  expect(fake.requests).toHaveLength(TURNS.length);
  return basename(box.recordFiles()[0]!, ".jsonl");
}

test("a reopened request log retains compact block digests, not historical request bodies", () => {
  const body = "x".repeat(100_000);
  const record = { append() {} } as any;
  const log = new RequestLog(record, [{ type: "block", id: "0123456789abcdef", value: { body } } as any]);
  const retained = [...(log as any).blocks.values()] as string[];
  expect(retained).toEqual([requestSha256(JSON.stringify({ body }))]);
  expect(retained[0]!.length).toBeLessThan(100);
});

test("every request of a several-turn session is rebuilt byte for byte from the record", async () => {
  const session = await severalTurns();

  for (const [i, received] of fake.requests.entries()) {
    const result = await box.run(["request", session, String(i + 1)]);
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(new TextDecoder().decode(received.bytes));
    expect(sha256(result.stdout)).toBe(sha256(received.bytes));
    expect(result.stderr).toContain("Verified");
    expect(result.stderr).toContain(sha256(received.bytes));
  }
});

test("each request event carries the hash of the bytes the provider received", async () => {
  await severalTurns();

  const requests = box.records()[0]!.filter((e) => e.type === "request") as any[];
  expect(requests.map((e) => e.index)).toEqual([1, 2, 3, 4]);
  expect(requests.map((e) => e.hash)).toEqual(fake.requests.map((r) => sha256(r.bytes)));
  expect(requests.map((e) => e.byteLength)).toEqual(fake.requests.map((r) => r.bytes.length));
  for (const event of requests) expect(event.url).toBe(`${fake.url}/v1/messages`);
});

test("the record captures the system prompt, model and settings, and stores each message once", async () => {
  await severalTurns();

  const text = readFileSync(box.recordFiles()[0]!, "utf8");
  const events = box.records()[0]!;
  const blocks = events.filter((e) => e.type === "block") as any[];
  const requests = events.filter((e) => e.type === "request") as any[];

  // Stored once: no block is written twice, and each turn's text appears in exactly one block.
  expect(new Set(blocks.map((b) => b.id)).size).toBe(blocks.length);
  for (const turn of TURNS) {
    expect(blocks.filter((b) => JSON.stringify(b.value).includes(JSON.stringify(turn).slice(1, -1)))).toHaveLength(1);
  }
  // The last request refers to seven messages (four questions, three replies) and holds none of their text.
  const last = requests.at(-1);
  expect(last.body.messages).toHaveLength(7);
  expect(JSON.stringify(last)).not.toContain("first question");
  // A request is written before its reply.
  expect(events.findIndex((e) => e.type === "request")).toBeLessThan(events.findIndex((e) => e.type === "assistant_message"));

  // What shapes the request is in the record: model, settings, system prompt.
  expect(last.body.model).toBe("claude-sonnet-4-5");
  expect(last.body.stream).toBe(true);
  expect(typeof last.body.max_tokens).toBe("number");
  expect(text).toContain("You are a senior software engineer");
  expect(last.body.system).toHaveProperty("$block");
});

test("a record that no longer matches the hash is reported loudly and nothing is printed", async () => {
  const session = await severalTurns();
  const file = box.recordFiles()[0]!;
  writeFileSync(file, readFileSync(file, "utf8").replaceAll("third question", "third questiom"));
  box.skipRebuildCheck("the record is tampered with on purpose");

  const tampered = await box.run(["request", session, "4"]);
  expect(tampered.code).not.toBe(0);
  expect(tampered.stdout).toBe("");
  expect(tampered.stderr).toContain("VERIFICATION FAILED");
  expect(tampered.stderr).not.toContain("Verified");

  // Requests sent before the changed message still verify.
  const earlier = await box.run(["request", session, "2"]);
  expect(earlier.code).toBe(0);
  expect(earlier.stderr).toContain("Verified");
});

test("asking for a request or session that does not exist fails with a clear message", async () => {
  const session = await severalTurns();

  const noRequest = await box.run(["request", session, "9"]);
  expect(noRequest.code).not.toBe(0);
  expect(noRequest.stderr).toContain("4 requests");

  const noSession = await box.run(["request", "20000101-000000-nosuch", "1"]);
  expect(noSession.code).not.toBe(0);
  expect(noSession.stderr).toContain("no session");
});

test("neither the API key nor the auth header value is anywhere in the session record", async () => {
  await severalTurns();

  // The key did go over the wire, as the x-api-key header.
  const sent = fake.requests[0]!.headers;
  expect(sent["x-api-key"]).toBe(KEY);

  const text = readFileSync(box.recordFiles()[0]!, "utf8");
  expect(text).not.toContain(KEY);
  for (const name of ["x-api-key", "authorization"]) {
    const value = sent[name];
    if (value) expect(text).not.toContain(value);
  }
  // Other headers are kept, since they shape the request.
  const request = box.records()[0]!.find((e) => e.type === "request") as any;
  expect(request.headers["anthropic-version"]).toBe(sent["anthropic-version"]);
});
