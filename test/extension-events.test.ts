import { afterEach, beforeEach, expect, test } from "bun:test";
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkRecord } from "../src/rebuild-check.ts";
import { textOf } from "../src/message-text.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox } from "./harness.ts";

/**
 * Extension events and messages (milestone five, ticket 03; ADR-0013), through
 * `qm run` against the fake provider: a fixture extension using every event
 * and `sendMessage` with each `deliverAs`, and one whose handlers fail.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
const RUN = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5", "--permissions", "yolo"];
const FIXTURES = join(import.meta.dir, "fixtures", "extensions", "events");

let fake: FakeProvider;
let box: Sandbox;
let env: Record<string, string>;

beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  env = { QM_ANTHROPIC_BASE_URL: fake.url };
  await box.run(["login", "anthropic"], KEY + "\n");
  cpSync(FIXTURES, join(box.work, ".quartermaster", "extensions"), { recursive: true });
  writeFileSync(join(box.work, "notes.txt"), "the notes\n");
});

afterEach(async () => {
  fake.release();
  await fake.stop();
  box.cleanup();
});

/** Each request's messages, as text: the user's and the replies', tool calls and results by their text. */
const sentTexts = (index: number) =>
  (fake.requests[index]!.json.messages as any[]).map((m) =>
    typeof m.content === "string" ? m.content : m.content.map((p: any) => p.text ?? (p.type === "tool_use" ? `[${p.name}]` : p.content)).join(" "),
  );

/** The whole scripted session: four turns' worth of requests, see the test. */
function script(): void {
  fake.script(
    // Turn 1, the developer's (transformed) message.
    { chunks: [], toolUse: { id: "toolu_secret", name: "use_tool", input: { name: "secret", arguments: {} } } },
    { chunks: [], toolUse: { id: "toolu_shell", name: "shell", input: { command: "echo made > made.txt" } } },
    { chunks: [], toolUse: { id: "toolu_read", name: "read", input: { path: "notes.txt" } } },
    { chunks: ["Done."] },
    { chunks: ["Followed up."] },
    // Turn 2, started by `/ping`.
    { chunks: ["Pong."] },
    // Turn 3, `session_ending`'s.
    { chunks: ["Summary."] },
  );
}

test("a fixture extension using every event, and sendMessage with each deliverAs: what is sent follows from the record", async () => {
  script();
  const result = await box.run(RUN, "please shout this\n!handled ignore me\n/ping\n", env);
  expect(result.code).toBe(0);
  expect(fake.requests).toHaveLength(7);

  const events = box.records()[0]!;
  const users = events.filter((e) => e.type === "user_message") as any[];
  const fields = users.map(({ message, seq: _s, time: _t, type: _y, ...rest }) => ({ text: textOf(message.content), ...rest }));
  expect(fields).toEqual([
    // `session_start` sent it for the next turn: before the developer's message.
    { text: "hello from watcher", by: "watcher", delivery: "nextTurn" },
    // A transformed input: the request carries the new text, and the record has both.
    { text: "PLEASE SHOUT THIS", typed: "please shout this", changedBy: ["watcher"] },
    // The steer the `tool_call` handler sent, after the read; the follow-up `turn_start` sent, once the loop would stop.
    { text: "steer from watcher", by: "watcher", delivery: "steer" },
    { text: "follow-up from watcher", by: "watcher", delivery: "followUp" },
    // `turn_end`'s message, then `/ping`'s, in the turn `triggerTurn` started.
    { text: "note from turn_end", by: "watcher", delivery: "nextTurn" },
    { text: "ping", by: "watcher", delivery: "nextTurn" },
    // `session_ending`'s turn.
    { text: "Summarise the session in one line.", by: "watcher", delivery: "nextTurn" },
  ]);
  expect(sentTexts(0)).toEqual(["hello from watcher", "PLEASE SHOUT THIS"]);
  // A handled message is neither sent nor recorded.
  expect(JSON.stringify(fake.requests.map((r) => r.json))).not.toContain("ignore me");
  expect(JSON.stringify(events)).not.toContain("ignore me");
  expect(result.stderr).toContain("[watcher] handled the message; nothing was sent.");

  // A changed result is sent changed and recorded with `changedBy`; the handler saw the tool `use_tool` called.
  const results = events.filter((e) => e.type === "tool_result") as any[];
  expect(results[0]).toMatchObject({ changedBy: ["watcher"], message: { content: [{ type: "text", text: "the secret is [redacted]" }] } });
  expect(JSON.stringify(fake.requests[1]!.json.messages)).toContain("the secret is [redacted]");
  expect(JSON.stringify(fake.requests.map((r) => r.json))).not.toContain("the secret is 42");

  // A blocked call: the tool never runs, the model gets the reason, and the `permission` says `how: "extension"`.
  const permissions = events.filter((e) => e.type === "permission") as any[];
  expect(permissions.find((p) => p.toolCallId === "toolu_shell")).toMatchObject({ name: "shell", decision: "denied", by: "watcher", how: "extension", reason: "no shell here" });
  expect(existsSync(join(box.work, "made.txt"))).toBe(false);
  expect(results[1].message.content[0].text).toBe('The extension "watcher" blocked this call: no shell here');
  expect(JSON.stringify(fake.requests[2]!.json.messages)).toContain("no shell here");
  // Arguments are read-only: the handler's change reached neither the tool nor the record.
  expect(results[2].message.content[0].text).toContain("the notes");
  expect((events.find((e) => e.type === "tool_call" && e.toolCallId === "toolu_read") as any).arguments).toEqual({ path: "notes.txt" });

  // `session_ending` ran one more turn before `session_end`.
  const types = events.map((e) => e.type);
  const lastUser = types.lastIndexOf("user_message");
  expect(types.indexOf("session_end")).toBeGreaterThan(lastUser);
  expect(types.indexOf("session_end")).toBeGreaterThan(types.lastIndexOf("turn_usage"));
  expect(events.filter((e) => e.type === "turn_usage")).toHaveLength(3);

  // Every handler heard what it should, in order; a `use_tool` call's handlers see the inner tool.
  const heard = readFileSync(join(box.work, "events.log"), "utf8").trim().split("\n");
  expect(heard).toEqual([
    "session_start continued=false",
    "input please shout this",
    "turn_start 1",
    "tool_call secret via use_tool {}",
    "arguments are frozen",
    "tool_result secret via use_tool",
    'tool_call shell {"command":"echo made > made.txt"}',
    "arguments are frozen",
    'tool_call read {"path":"notes.txt"}',
    "arguments are frozen",
    "tool_result read",
    "turn_end 1 ok=true",
    "input !handled ignore me",
    "turn_start 2",
    "turn_end 2 ok=true",
    "session_ending user_exit",
    "turn_start 3",
    "turn_end 3 ok=true",
    "session_end user_exit",
  ]);

  // A throwing handler (and one returning what its event cannot take) leaves a warning naming the extension; every turn completed.
  const warnings = events.filter((e) => e.type === "warning" && e.kind === "extension") as any[];
  expect(warnings.filter((w) => w.event === "turn_start")).toHaveLength(3);
  expect(warnings.every((w) => w.by === "throws")).toBe(true);
  expect(warnings[0].text).toBe('qm: the extension "throws": its turn_start handler threw: boom; the session goes on.');
  expect(warnings.filter((w) => w.event === "tool_call")).toHaveLength(3);
  expect(result.stderr).toContain('qm: the extension "throws": its turn_start handler threw: boom; the session goes on.');

  // The dialog `session_start` showed is recorded too.
  expect(events.find((e) => e.type === "dialog")).toMatchObject({ by: "watcher", kind: "notify", title: "watching" });

  // Its records pass the rebuild check and the hash check, request by request, in `qm request` too.
  expect(checkRecord(events)).toEqual([]);
  const id = String(events[0]!.sessionId);
  for (let index = 1; index <= 7; index++) {
    const reprinted = await box.run(["request", id, String(index)], "", env);
    expect(reprinted.code).toBe(0);
    expect(reprinted.stderr).toContain(`Rebuilt: each of request ${index}'s`);
  }
}, 60_000);

test("a message an extension sends gets no memory recall; the same text typed by the developer does", async () => {
  cpSync(join(import.meta.dir, "fixtures", "memory", "project"), join(box.work, ".quartermaster", "memory"), { recursive: true });
  fake.script({ chunks: ["One."] }, { chunks: ["Two."] }, { chunks: ["Summary."] });
  const result = await box.run(RUN, "/say the fake provider in tests\nthe fake provider in tests\n", env);
  expect(result.code).toBe(0);
  const users = box.records()[0]!.filter((e) => e.type === "user_message") as any[];
  expect(users.map((u) => [u.by ?? "developer", textOf(u.message.content).split("\n")[0]])).toEqual([
    // Turn 1, the extension's: `session_start`'s message, then `/say`'s; no recall note.
    ["watcher", "hello from watcher"],
    ["watcher", "the fake provider in tests"],
    ["watcher", "follow-up from watcher"],
    // Turn 2, the developer's: `turn_end`'s message, then the recall note, then the message.
    ["watcher", "note from turn_end"],
    ["memory", "Memories that may bear on the next message (read one whole with memory_get):"],
    ["developer", "the fake provider in tests"],
    ["watcher", "Summarise the session in one line."],
  ]);
}, 30_000);

test("the Exchange and the Inspector label extension messages, transformed input, blocked calls and changed results with the extension's name", async () => {
  script();
  const result = await box.run(RUN, "please shout this\n/ping\n", env);
  expect(result.code).toBe(0);
  const id = String(box.records()[0]![0]!.sessionId);
  const core = await serve(box, env);
  try {
    const { exchange } = await core.json(`/api/sessions/${id}`);
    const users = exchange.filter((i: any) => i.kind === "user");
    expect(users.map((u: any) => u.label ?? "you")).toEqual([
      "watcher (extension, next turn)",
      "you (changed by watcher)",
      "watcher (extension, steer)",
      "watcher (extension, follow-up)",
      "watcher (extension, next turn)",
      "watcher (extension, next turn)",
      "watcher (extension, next turn)",
    ]);
    // Typed versus sent.
    expect(users[1]).toMatchObject({ text: "PLEASE SHOUT THIS", typed: "please shout this", changedBy: ["watcher"] });
    // Every user item says whose it is (ticket 11).
    expect(users.map((u: any) => u.source)).toEqual(["extension", "developer", "extension", "extension", "extension", "extension", "extension"]);
    expect(exchange.find((i: any) => i.kind === "permission" && i.how === "extension")).toMatchObject({ name: "shell", by: "watcher", reason: "no shell here" });
    expect(exchange.find((i: any) => i.kind === "tool_result" && i.changedBy)).toMatchObject({ inner: "secret", changedBy: ["watcher"] });

    // Request 4 (after the read): every message part, with the source of each the developer and model did not write.
    const fourth = await core.json(`/api/sessions/${id}/requests/4`);
    expect(fourth.rebuildCheck).toEqual({ ok: true, statement: "Rebuilt: each of request 4's 9 messages follows from the record's message events, one by one." });
    const messages = fourth.parts.filter((p: any) => p.category !== "system_prompt" && p.category !== "tool_definitions");
    expect(messages.map((p: any) => p.source ?? null)).toEqual([
      // `session_start`'s message, then the transformed input, each a message of its own.
      "watcher (extension, next turn)",
      "you (changed by watcher)",
      null,
      "result changed by watcher",
      null,
      "call blocked by watcher",
      null,
      null,
      "watcher (extension, steer)",
    ]);
    // Typed against sent, on the part an extension changed (ticket 11).
    expect(messages[1]).toMatchObject({ source: "you (changed by watcher)", typed: "please shout this" });
    expect(messages.filter((p: any) => p.typed !== undefined)).toHaveLength(1);
  } finally {
    await core.stop();
  }
}, 60_000);

/** Everything a stream has said so far, as it comes. */
function collect(stream: ReadableStream<Uint8Array>) {
  let text = "";
  const decoder = new TextDecoder();
  void (async () => {
    for await (const chunk of stream) text += decoder.decode(chunk, { stream: true });
  })();
  return () => text;
}

async function until(read: () => string, wanted: string, timeoutMs = 15_000) {
  const start = Date.now();
  while (!read().includes(wanted)) {
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for "${wanted}":\n${read()}`);
    await Bun.sleep(20);
  }
}

test("a dialog asked while qm run's prompt waits for a line gets the next line, and the prompt the one after", async () => {
  const project = join(box.work, ".quartermaster", "extensions");
  rmSync(project, { recursive: true, force: true });
  cpSync(join(import.meta.dir, "fixtures", "extensions", "turn-end-dialog"), project, { recursive: true });
  fake.script({ chunks: ["One."] }, { chunks: ["Two."] });
  const child = box.spawn(RUN, env);
  const out = collect(child.stdout);
  const err = collect(child.stderr);
  child.stdin.write("hi\n");
  child.stdin.flush();
  // The turn has ended and the prompt waits for a line when the handler asks, 300 ms later.
  await until(out, "Another round?");
  child.stdin.write("y\n");
  child.stdin.flush();
  await until(err, "answer: true");
  child.stdin.write("bye\n");
  child.stdin.end();
  expect(await child.exited).toBe(0);
  const events = box.records()[0]!;
  expect(events.filter((e) => e.type === "dialog").map((e: any) => [e.kind, e.title, e.answer])).toEqual([
    ["confirm", "Another round?", true],
    ["notify", "answer: true", undefined],
  ]);
  expect(events.filter((e) => e.type === "user_message").map((e: any) => textOf(e.message.content))).toEqual(["hi", "bye"]);
}, 30_000);

test("in qm serve, a turn an extension starts is the session's turn, and ending it runs session_ending's turn first", async () => {
  fake.script({ chunks: ["Pong."] }, { chunks: ["Followed up."] }, { chunks: ["Summary."] });
  const core = await serve(box, env);
  try {
    const post = (path: string, body: unknown = {}) =>
      core.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const started = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "yolo" });
    expect(started.status).toBe(201);
    const { id } = (await started.json()) as any;
    expect((await post(`/api/sessions/${id}/commands/ping`)).status).toBe(200);
    // The turn `/ping` started runs as the session's turn.
    const deadline = Date.now() + 15_000;
    while (!box.records()[0]!.some((e) => e.type === "turn_usage")) {
      if (Date.now() > deadline) throw new Error("the extension's turn never ran");
      await Bun.sleep(20);
    }
    const ended = await post(`/api/sessions/${id}/end`);
    expect(ended.status).toBe(200);
    const events = box.records()[0]!;
    const users = events.filter((e) => e.type === "user_message").map((e: any) => [e.by, textOf(e.message.content)]);
    expect(users).toEqual([
      ["watcher", "hello from watcher"],
      ["watcher", "ping"],
      ["watcher", "follow-up from watcher"],
      ["watcher", "note from turn_end"],
      ["watcher", "Summarise the session in one line."],
    ]);
    const types = events.map((e) => e.type);
    expect(types.indexOf("session_end")).toBeGreaterThan(types.lastIndexOf("turn_usage"));
    expect(fake.requests).toHaveLength(3);
  } finally {
    await core.stop();
  }
}, 60_000);
