import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setCredential } from "../src/credentials.ts";
import type { RunnerEvent } from "../src/events.ts";
import { connect } from "../src/gateway.ts";
import { Session } from "../src/runner.ts";
import { noExtensions } from "../src/extensions.ts";
import { newSessionId } from "../src/record.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { checkRecords } from "./harness.ts";

// The runner in-process, as `qm serve` will drive it: everything it has to say comes as events.

let fake: FakeProvider;
let root: string;
const saved = { home: process.env.QM_HOME, base: process.env.QM_ANTHROPIC_BASE_URL };

beforeEach(() => {
  fake = startFakeProvider();
  root = mkdtempSync(join(tmpdir(), "qm-events-"));
  process.env.QM_HOME = join(root, "home");
  process.env.QM_ANTHROPIC_BASE_URL = fake.url;
  setCredential("anthropic", { kind: "api-key", key: "sk-ant-test-0000-not-a-real-key" });
});

afterEach(async () => {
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

async function session(answers: (string | undefined)[] = []) {
  const events: RunnerEvent[] = [];
  // Where the session stands (`phase_changed`) is kept apart: the other events are what a turn says.
  const phases: Extract<RunnerEvent, { type: "phase_changed" }>["phase"][] = [];
  const s = new Session({
    connection: await connect("anthropic", "claude-sonnet-4-5"),
    cwd: root,
    permissionLevel: "ask",
    onEvent: (event) => (event.type === "phase_changed" ? phases.push(event.phase) : events.push(event)),
    readAnswer: async () => answers.shift(),
    extensions: noExtensions(newSessionId()),
  });
  return { s, events, phases };
}

test("a turn's reply arrives as text deltas, then its usage, then the end of the turn", async () => {
  fake.script({ chunks: ["Hello ", "there."], usage: { input: 42, output: 7 } });
  const { s, events, phases } = await session();

  expect(await s.turn("hi")).toBe(true);
  expect(phases.map((phase) => phase.kind)).toEqual(["turn", "idle"]);
  expect(s.phase).toEqual({ kind: "idle" });

  expect(events.filter((e) => e.type === "text_delta").map((e) => (e as any).text)).toEqual(["Hello ", "there."]);
  expect(events.map((e) => e.type).filter((t) => t !== "text_delta")).toEqual(["turn_started", "usage_progress", "turn_usage", "turn_ended"]);
  const usage = events.find((e) => e.type === "turn_usage") as Extract<RunnerEvent, { type: "turn_usage" }>;
  expect(usage.usage.turn).toBe(1);
  expect(usage.usage.tokens.input).toBe(42);
  expect(usage.total.turns).toBe(1);
  expect(events.at(-1)).toEqual({ type: "turn_ended", turn: 1, ok: true, interrupted: false });
});

test("a tool call that needs permission reports the call, the question with its description, and the decision", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "call_1", name: "write", input: { path: "a.txt", content: "hi" } } },
    { chunks: ["Done."] },
  );
  const { s, events } = await session(["y"]);

  await s.turn("write it");

  const shown = events.filter((e) => e.type !== "text_delta" && e.type !== "turn_started" && e.type !== "usage_progress" && e.type !== "turn_usage" && e.type !== "turn_ended");
  expect(shown).toEqual([
    // a.txt did not exist: `previous` is null, everything written is new.
    { type: "tool_call", toolCallId: "call_1", name: "write", arguments: { path: "a.txt", content: "hi" }, previous: null },
    {
      type: "permission_asked",
      toolCallId: "call_1",
      name: "write",
      arguments: { path: "a.txt", content: "hi" },
      description: "Permission needed to write a.txt (2 characters):\n  | hi",
      previous: null,
    },
    { type: "permission_decided", toolCallId: "call_1", name: "write", decision: "allowed", by: "user", how: "asked" },
    { type: "tool_result", toolCallId: "call_1", name: "write", text: "Created a.txt (2 characters).", isError: false },
  ]);
});

test("a prompt with no one to answer is decided as denied for end of input", async () => {
  fake.script({ chunks: [], toolUse: { id: "call_1", name: "shell", input: { command: "echo x" } } }, { chunks: ["Ok."] });
  const { s, events } = await session([]);

  await s.turn("run it");

  expect(events.find((e) => e.type === "permission_decided")).toEqual({
    type: "permission_decided",
    toolCallId: "call_1",
    name: "shell",
    decision: "denied",
    by: "end_of_input",
    how: "asked",
  });
});

test("a failed turn reports the failure line in the words the command line prints", async () => {
  // Nothing scripted, so the fake rejects the request.
  const { s, events } = await session();

  expect(await s.turn("hi")).toBe(false);

  const failure = events.find((e) => e.type === "failure") as Extract<RunnerEvent, { type: "failure" }>;
  expect(failure.text).toStartWith("qm: the provider request failed");
  expect(events.at(-1)).toMatchObject({ type: "turn_ended", ok: false, interrupted: false });
});

test("request gates are asked before each request, told its tokens and events, and stop when removed", async () => {
  fake.script({ chunks: ["One."], usage: { input: 40, output: 2, cacheRead: 5 } }, { chunks: ["Two."], usage: { input: 10, output: 1 } });
  const { s } = await session();
  const seen = { permits: 0, tokens: [] as number[], events: 0, second: 0 };
  const ungate = s.addRequestGate({
    permit: () => (seen.permits++, true),
    charge: (tokens) => seen.tokens.push(tokens),
    activity: () => seen.events++,
  });
  const ungateSecond = s.addRequestGate({ permit: () => (seen.second++, true) });
  expect(await s.turn("hi")).toBe(true);
  expect(seen).toMatchObject({ permits: 1, tokens: [47], second: 1 });
  expect(seen.events).toBeGreaterThan(0);

  // Removing a gate leaves the other in force; a refusal stops the request before it is sent.
  ungate();
  ungateSecond();
  const refuse = s.addRequestGate({ permit: () => false });
  const before = { ...seen, tokens: [...seen.tokens] };
  expect(await s.turn("again")).toBe(false);
  expect(fake.requests).toHaveLength(1);
  expect(seen).toEqual(before);

  refuse();
  expect(await s.turn("last")).toBe(true);
  expect(fake.requests).toHaveLength(2);
});

test("the runner writes nothing to stdout or stderr itself", async () => {
  fake.script({ chunks: [], toolUse: { id: "call_1", name: "shell", input: { command: "echo x" } } }, { chunks: ["Ok."] });
  const writes: string[] = [];
  const out = process.stdout.write;
  const err = process.stderr.write;
  const log = console.error;
  process.stdout.write = ((text: string) => (writes.push(text), true)) as typeof out;
  process.stderr.write = ((text: string) => (writes.push(text), true)) as typeof err;
  console.error = (...args: unknown[]) => void writes.push(args.join(" "));
  try {
    const { s } = await session(["n"]);
    await s.turn("run it");
    await s.turn("and fail");
  } finally {
    process.stdout.write = out;
    process.stderr.write = err;
    console.error = log;
  }
  expect(writes).toEqual([]);
});

test("each response sends usage_progress with the turn's tokens so far and the context; none of it is recorded (milestone six)", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "call_p1", name: "read", input: { path: "a.txt" } }, usage: { input: 100, output: 10 } },
    { chunks: ["Done."], usage: { input: 150, output: 20 } },
  );
  await Bun.write(join(root, "a.txt"), "hello\n");
  const { s, events } = await session();

  await s.turn("read it");

  const progress = events.filter((e): e is Extract<RunnerEvent, { type: "usage_progress" }> => e.type === "usage_progress");
  // One per response, the turn's tokens summed as they come; the context is what the next request carries.
  expect(progress.map((e) => e.turn)).toEqual([
    { input: 100, output: 10, cacheRead: 0, cacheWrite: 0 },
    { input: 250, output: 30, cacheRead: 0, cacheWrite: 0 },
  ]);
  expect(progress.map((e) => e.context.tokens)).toEqual([110, 170]);
  expect(progress[0]!.context.limit).toBe(200_000);
  // The last figures agree with the turn's usage, which stays the record's one account of it.
  const usage = events.find((e) => e.type === "turn_usage") as Extract<RunnerEvent, { type: "turn_usage" }>;
  expect(progress.at(-1)!.turn).toEqual(usage.usage.tokens);
  expect(progress.at(-1)!.context.tokens).toBe(usage.usage.context.tokens);
  const sessions = join(root, "home", "sessions");
  const record = readdirSync(sessions).filter((f) => f.endsWith(".jsonl")).map((f) => Bun.file(join(sessions, f)).text());
  for (const text of await Promise.all(record)) expect(text).not.toContain("usage_progress");
});
