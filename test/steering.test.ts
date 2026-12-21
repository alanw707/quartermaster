import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setCredential } from "../src/credentials.ts";
import type { RunnerEvent } from "../src/events.ts";
import { connect } from "../src/gateway.ts";
import { noExtensions } from "../src/extensions.ts";
import { newSessionId, readEvents } from "../src/record.ts";
import { allRequests } from "../src/inspect.ts";
import { Session } from "../src/runner.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { checkRecords } from "./harness.ts";

// Steering and follow-ups (milestone five, ticket 05), on the runner in-process.

let fake: FakeProvider;
let root: string;
const saved = { home: process.env.QM_HOME, base: process.env.QM_ANTHROPIC_BASE_URL };

beforeEach(() => {
  fake = startFakeProvider();
  root = mkdtempSync(join(tmpdir(), "qm-steer-"));
  process.env.QM_HOME = join(root, "home");
  process.env.QM_ANTHROPIC_BASE_URL = fake.url;
  setCredential("anthropic", { kind: "api-key", key: "sk-ant-test-0000-not-a-real-key" });
});

afterEach(async () => {
  fake.release();
  await fake.stop();
  process.env.QM_HOME = saved.home;
  process.env.QM_ANTHROPIC_BASE_URL = saved.base;
  if (saved.home === undefined) delete process.env.QM_HOME;
  if (saved.base === undefined) delete process.env.QM_ANTHROPIC_BASE_URL;
  try {
    // Every record the test made passes the hash check and the rebuild check (ADR-0013).
    checkRecords(existsSync(join(root, "home", "sessions")) ? readdirSync(join(root, "home", "sessions")).filter((f) => f.endsWith(".jsonl")).map((f) => join(root, "home", "sessions", f)) : []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

/**
 * A session whose permission prompts wait for `answer`: a shell call is held
 * open, asked about, until the test answers it.
 */
async function session() {
  const events: RunnerEvent[] = [];
  let give: (answer: string | undefined) => void = () => {};
  const asked = Promise.withResolvers<void>();
  const s = new Session({
    connection: await connect("anthropic", "claude-sonnet-4-5"),
    cwd: root,
    permissionLevel: "ask",
    extensions: noExtensions(newSessionId()),
    onEvent: (event) => events.push(event),
    readAnswer: (signal) =>
      new Promise((resolve) => {
        give = resolve;
        signal?.addEventListener("abort", () => resolve(undefined));
        asked.resolve();
      }),
  });
  return { s, events, asked: asked.promise, answer: (text: string) => give(text) };
}

const record = (s: Session) => readEvents(s.record.path);
const userTexts = (request: any): string[] =>
  request.json.messages
    .filter((m: any) => m.role === "user")
    .flatMap((m: any) => (Array.isArray(m.content) ? m.content : [{ type: "text", text: m.content }]))
    .filter((part: any) => part.type === "text")
    .map((part: any) => part.text);

test("a steer sent while a tool call is held open is in the next request, after the tool result", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "call_1", name: "shell", input: { command: "echo held" } } },
    { chunks: ["Steered."] },
  );
  const { s, events, asked, answer } = await session();

  const turn = s.turn("run it");
  await asked;
  const queued = s.queue.add("use the other folder", "steer");
  expect(s.queue.items).toEqual([{ id: queued.id, text: "use the other folder", kind: "steer" }]);
  // Queued, not delivered: nothing of it is in the record yet.
  expect(JSON.stringify(record(s))).not.toContain("use the other folder");
  answer("y");
  await turn;

  expect(fake.requests).toHaveLength(2);
  // The first request never had it; the next one has the tool result, then the steer.
  expect(JSON.stringify(fake.requests[0]!.json)).not.toContain("use the other folder");
  const sent = JSON.stringify(fake.requests[1]!.json.messages);
  expect(sent.indexOf("tool_result")).toBeGreaterThan(-1);
  expect(sent.indexOf("use the other folder")).toBeGreaterThan(sent.indexOf("tool_result"));
  expect(userTexts(fake.requests[1]).at(-1)).toBe("use the other folder");

  const events_ = record(s);
  const kinds = events_.filter((e) => ["tool_result", "user_message", "request"].includes(e.type)).map((e) => e.type);
  expect(kinds).toEqual(["user_message", "request", "tool_result", "user_message", "request"]);
  const steer = events_.filter((e) => e.type === "user_message")[1]!;
  expect(steer.delivery).toBe("steer");
  expect((steer.message as any).content).toEqual([{ type: "text", text: "use the other folder" }]);
  expect(s.queue.items).toEqual([]);
  // The stream heard the queue change twice: when the steer was queued, and when it was taken.
  const changes = events.filter((e) => e.type === "queue_changed") as Extract<RunnerEvent, { type: "queue_changed" }>[];
  expect(changes.map((c) => c.items.length)).toEqual([1, 0]);
});

test("a follow-up is delivered only after the final reply, and a second turn of the loop runs", async () => {
  fake.script({ chunks: ["First ", "answer."], holdLast: true }, { chunks: ["Second answer."] });
  const { s } = await session();

  const turn = s.turn("first task");
  while (fake.requests.length < 1) await Bun.sleep(5);
  s.queue.add("then do the next one", "followUp");
  expect(JSON.stringify(record(s))).not.toContain("then do the next one");
  fake.release();
  expect(await turn).toBe(true);

  expect(fake.requests).toHaveLength(2);
  // The first request did not have it; the second has the whole first reply before it.
  expect(userTexts(fake.requests[0])).toEqual(["first task"]);
  const second = fake.requests[1]!.json.messages as any[];
  expect(second.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
  expect(userTexts(fake.requests[1]).at(-1)).toBe("then do the next one");

  const events = record(s);
  const order = events.filter((e) => ["user_message", "assistant_message"].includes(e.type));
  expect(order.map((e) => [e.type, e.delivery])).toEqual([
    ["user_message", undefined],
    ["assistant_message", undefined],
    ["user_message", "followUp"],
    ["assistant_message", undefined],
  ]);
  expect(s.lastReply()).toBe("Second answer.");
});

test("a steer queued during the final reply is delivered before any follow-up, each marked", async () => {
  fake.script({ chunks: ["Reply ", "one."], holdLast: true }, { chunks: ["Reply two."] }, { chunks: ["Reply three."] });
  const { s } = await session();

  const turn = s.turn("go");
  while (fake.requests.length < 1) await Bun.sleep(5);
  s.queue.add("later", "followUp");
  s.queue.add("now", "steer");
  fake.release();
  await turn;

  // The steer is taken first: the loop checks for steers before it would stop.
  // The follow-up waits until the steer's reply is in and the loop would stop again.
  expect(fake.requests).toHaveLength(3);
  expect(userTexts(fake.requests[1])).toEqual(["go", "now"]);
  expect(userTexts(fake.requests[2])).toEqual(["go", "now", "later"]);
  const delivered = record(s).filter((e) => e.type === "user_message").map((e) => e.delivery);
  expect(delivered).toEqual([undefined, "steer", "followUp"]);
});

test("an interrupt empties the queue and hands its items back in the interrupted event; none is recorded", async () => {
  fake.script({ chunks: [], toolUse: { id: "call_1", name: "shell", input: { command: "echo held" } } });
  const { s, events, asked } = await session();

  const turn = s.turn("run it");
  await asked;
  s.queue.add("a steer", "steer");
  s.queue.add("a follow-up", "followUp");
  expect(s.interrupt()).toBe("interrupted");
  await turn;

  const interrupted = events.find((e) => e.type === "interrupted") as Extract<RunnerEvent, { type: "interrupted" }>;
  expect(interrupted.queue.map(({ text, kind }) => ({ text, kind }))).toEqual([
    { text: "a steer", kind: "steer" },
    { text: "a follow-up", kind: "followUp" },
  ]);
  expect(s.queue.items).toEqual([]);
  expect(fake.requests).toHaveLength(1);
  const text = JSON.stringify(record(s));
  expect(text).not.toContain("a steer");
  expect(text).not.toContain("a follow-up");
});

test("queued items can be edited and removed until they are delivered", async () => {
  fake.script({ chunks: [], toolUse: { id: "call_1", name: "shell", input: { command: "echo held" } } }, { chunks: ["Ok."] });
  const { s, asked, answer } = await session();

  const turn = s.turn("run it");
  await asked;
  const a = s.queue.add("frist", "steer");
  const b = s.queue.add("drop me", "steer");
  expect(s.queue.edit(a.id, "first")).toBe(true);
  expect(s.queue.remove(b.id)).toBe(true);
  expect(s.queue.remove(b.id)).toBe(false);
  expect(s.queue.edit("nope", "x")).toBe(false);
  answer("y");
  await turn;

  expect(userTexts(fake.requests[1]).at(-1)).toBe("first");
  expect(JSON.stringify(fake.requests[1]!.json)).not.toContain("drop me");
});

test("nothing can be queued while no turn runs", async () => {
  const { s } = await session();
  expect(() => s.queue.add("too early", "steer")).toThrow(/no turn is running/);
});

test("redirecting a partial reply keeps a replayable record and leaves the turn running", async () => {
  fake.script({ chunks: ["Starting", " obsolete"], holdLast: true }, { chunks: ["Redirected"] });
  const { s, events } = await session();
  const turn = s.turn("start");
  while (!events.some(e => e.type === "text_delta")) await Bun.sleep(5);
  s.queue.add("redirect", "steer");
  s.steerNow();
  expect(await turn).toBe(true);
  expect(fake.requests).toHaveLength(2);
  expect(userTexts(fake.requests[1])).toEqual(["start", "redirect"]);
  expect(allRequests(readEvents(s.record.path))[0]).toMatchObject({ interruption: "steered", failed: false });
  expect(events.filter(e => e.type === "failure" || e.type === "interrupted")).toEqual([]);
  fake.release();
  s.end("user_exit");
});
