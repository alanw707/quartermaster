import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, type Sandbox } from "./harness.ts";
import { rebuildRequest, RequestLog, RequestRebuilder, sha256 as requestSha256 } from "../src/requests.ts";
import { readContinuationRecord } from "../src/record.ts";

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
  // Written by default as a continuation of the request before (ADR-0030, on from 0.5.15): its list resolved.
  const list = (request: any): unknown[] => Array.isArray(request.body.messages) ? request.body.messages
    : [...list(requests.find((r) => r.index === request.body.messages.$prev)).slice(0, request.body.messages.keep), ...request.body.messages.add];
  const last = requests.at(-1);
  expect(list(last)).toHaveLength(7);
  expect(JSON.stringify(last)).not.toContain("first question");
  // A request is written before its reply.
  expect(events.findIndex((e) => e.type === "request")).toBeLessThan(events.findIndex((e) => e.type === "assistant_message"));

  // What shapes the request is in the record: model, settings, system prompt.
  expect(last.body.model).toBe("claude-sonnet-4-5");
  expect(last.body.stream).toBe(true);
  expect(typeof last.body.max_tokens).toBe("number");
  expect(text).toContain("Work as a pragmatic, senior software engineer");
  expect(last.body.system).toHaveProperty("$block");
});

test("continuation reads old request bodies incrementally instead of retaining them all", () => {
  const file = join(box.work, "large-record.jsonl");
  const oldBody = "old-".repeat(500_000);
  const rows = [
    { seq: 0, time: "now", type: "request", index: 1, body: oldBody },
    { seq: 1, time: "now", type: "block", id: "0123456789abcdef", value: { content: "keep" } },
    { seq: 2, time: "now", type: "request", index: 2, body: { input: [{ $block: "0123456789abcdef" }] } },
  ];
  writeFileSync(file, rows.map(row => JSON.stringify(row)).join("\n") + "\n");
  const events = readContinuationRecord(file, () => {});
  expect(events[0]!.body).toBeUndefined();
  expect(events[1]!.value).toEqual({ content: "keep" });
  expect(events[2]!.body).toEqual({ input: [{ $block: "0123456789abcdef" }] });
});

test("Responses input arrays store each message as a block once and rebuild byte-for-byte", () => {
  const events: any[] = [];
  const record = { append(type: string, fields: Record<string, unknown>) { events.push({ type, ...fields }); } } as any;
  const first = { role: "user", content: [{ type: "input_text", text: "A repeated Responses message" }] };
  const second = { type: "function_call_output", call_id: "call-1", output: "A repeated tool result" };
  const body = (input: unknown[]) => JSON.stringify({ model: "gpt-test", input, tools: [{ type: "function", name: "read" }], stream: true });
  const log = new RequestLog(record);
  const one = new TextEncoder().encode(body([first]));
  const two = new TextEncoder().encode(body([first, second]));
  log.write({ method: "POST", url: "https://example.test/responses", headers: {}, bytes: one });
  log.write({ method: "POST", url: "https://example.test/responses", headers: {}, bytes: two });
  const requests = events.filter(event => event.type === "request");
  expect(requests).toHaveLength(2);
  expect((requests[1]!.body.input as any[]).every(ref => typeof ref.$block === "string")).toBe(true);
  expect(JSON.stringify(requests[1])).not.toContain("A repeated Responses message");
  expect(JSON.stringify(requests[1])).not.toContain("A repeated tool result");
  const rebuiltOne = rebuildRequest(events, 1);
  const rebuiltTwo = rebuildRequest(events, 2);
  expect(rebuiltOne.ok && new TextDecoder().decode(rebuiltOne.bytes)).toBe(body([first]));
  expect(rebuiltTwo.ok && new TextDecoder().decode(rebuiltTwo.bytes)).toBe(body([first, second]));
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

test("a request log reusing the request before it writes exactly what one working from the text alone writes", () => {
  const events: any[] = [];
  const record = { append(type: string, fields: Record<string, unknown>) { events.push({ seq: events.length, type, ...fields }); } } as any;
  const log = new RequestLog(record);
  const mark = { type: "ephemeral" };
  const message = (i: number, marked = false) => ({ role: i % 2 ? "assistant" : "user", content: [{ type: "text", text: `message ${i} é ✓`, ...(marked ? { cache_control: mark } : {}) }] });
  const conversation = (n: number, changed?: number) => Array.from({ length: n }, (_, i) => i === changed ? { role: "user", content: "changed" } : message(i, i === n - 1));
  const anthropic = (messages: unknown[], system = "You are a test.") =>
    JSON.stringify({ model: "claude-test", messages, max_tokens: 1000, stream: true, system: [{ type: "text", text: system }], tools: [{ name: "read", input_schema: { type: "object" } }] });
  const bodies = [
    anthropic(conversation(1)),
    anthropic(conversation(3)),
    anthropic(conversation(5)),
    // An earlier message changed: everything after it is at a new place.
    anthropic(conversation(6, 1)),
    anthropic(conversation(7, 1), "A new system prompt."),
    // Not as JSON.stringify writes it: kept raw, and the next one starts over.
    anthropic(conversation(8, 1)).replace('"stream":true', '"stream": true'),
    anthropic(conversation(9, 1)),
    "not json",
    JSON.stringify({ model: "gpt-test", instructions: "Be brief.", input: conversation(2), tools: [] }),
    JSON.stringify({ model: "gpt-test", instructions: "Be brief.", input: conversation(4), tools: [] }),
    // A number where a block was: never taken for the earlier text it starts with.
    JSON.stringify({ model: "gpt-test", instructions: 5, input: conversation(4), tools: [] }),
    JSON.stringify({ model: "gpt-test", instructions: 55, input: conversation(4), tools: [] }),
  ];
  for (const [i, text] of bodies.entries()) {
    const before = events.length;
    const parsed = log.write({ method: "POST", url: "https://example.test/v1", headers: {}, bytes: new TextEncoder().encode(text) });
    // A log reopened on the record so far knows the same blocks but nothing of the request before.
    const alone: any[] = [];
    const fresh = new RequestLog({ append(type: string, fields: Record<string, unknown>) { alone.push({ seq: before + alone.length, type, ...fields }); } } as any, events.slice(0, before));
    const parsedAlone = fresh.write({ method: "POST", url: "https://example.test/v1", headers: {}, bytes: new TextEncoder().encode(text) });
    expect(JSON.stringify(events.slice(before))).toBe(JSON.stringify(alone));
    expect(parsed).toEqual(parsedAlone);
    const request = events.at(-1);
    if (request.encoding === "refs") {
      const rebuilt = rebuildRequest(events, i + 1);
      expect(rebuilt.ok && new TextDecoder().decode(rebuilt.bytes)).toBe(text);
    }
  }
  expect(events.filter((e) => e.type === "request").map((e) => e.encoding)).toEqual(["refs", "refs", "refs", "refs", "refs", "raw", "refs", "raw", "refs", "refs", "refs", "refs"]);
});

test("rebuilding a record's requests in one walk gives what rebuilding each from the whole record gives", () => {
  const events: any[] = [];
  const record = { append(type: string, fields: Record<string, unknown>) { events.push({ seq: events.length, type, ...fields }); } } as any;
  const log = new RequestLog(record);
  const mark = { type: "ephemeral" };
  const turns = (n: number) => Array.from({ length: n }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: [{ type: "text", text: `turn ${i}`, ...(i === n - 1 ? { cache_control: mark } : {}) }] }));
  for (const n of [1, 3, 5, 7]) {
    log.write({ method: "POST", url: "https://example.test/v1", headers: {}, bytes: new TextEncoder().encode(JSON.stringify({ model: "m", messages: turns(n), system: "s", tools: [{ name: "t" }] })) });
  }
  // A request whose hash no longer matches is left to rebuildRequest, which says why.
  const last = events.findLast((e) => e.type === "request");
  events.push({ ...last, seq: events.length, index: 5, hash: "sha256:" + "0".repeat(64) });
  const rebuilder = new RequestRebuilder();
  let walked = 0;
  for (const request of events.filter((e) => e.type === "request")) {
    while (events[walked].seq < request.seq) rebuilder.add(events[walked++]);
    const one = rebuildRequest(events, request.index);
    const fast = rebuilder.rebuild(request);
    if (!one.ok) {
      expect(fast).toBeUndefined();
      continue;
    }
    expect(fast?.hash).toBe(one.hash);
    expect(fast?.body).toEqual(JSON.parse(new TextDecoder().decode(one.bytes)));
  }
});
