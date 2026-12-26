import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { checkMessages, checkMessagesInBody, checkRecord } from "../src/rebuild-check.ts";
import type { SessionEvent } from "../src/record.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, type Sandbox } from "./harness.ts";

/**
 * The per-message rebuild check (milestone five, ticket 03; ADR-0013): each
 * request's messages, rebuilt from the record's message events alone, equal
 * the messages sent, one by one. `qm request` reports it beside the hash check.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
const RUN = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5", "--permissions", "yolo"];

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

/** A two-turn session with a tool call between: user, reply with a call, the result, a reply, then a second message. */
async function session(): Promise<{ id: string; path: string; events: SessionEvent[] }> {
  writeFileSync(`${box.work}/notes.txt`, "the notes\n");
  fake.script(
    { chunks: ["Reading."], toolUse: { id: "toolu_1", name: "read", input: { path: "notes.txt" } } },
    { chunks: ["They say: the notes."] },
    { chunks: ["Bye."] },
  );
  const result = await box.run(RUN, "read my notes\nthanks\n", env);
  expect(result.code).toBe(0);
  const path = box.recordFiles()[0]!;
  const events = box.records()[0]!;
  return { id: String(events[0]!.sessionId), path, events };
}

/** The record with one event left out, as if edited by hand, its sequence numbers kept as they were. */
function without(path: string, drop: (event: SessionEvent) => boolean): SessionEvent[] {
  const lines = readFileSync(path, "utf8").split("\n").filter(Boolean);
  const kept = lines.filter((line) => !drop(JSON.parse(line)));
  expect(kept.length).toBe(lines.length - 1);
  writeFileSync(path, kept.join("\n") + "\n");
  return kept.map((line) => JSON.parse(line));
}

test("every request of a session follows from its message events, one by one, and names the events each message came from", async () => {
  const { events } = await session();
  expect(checkRecord(events)).toEqual([]);

  // Request 3 sends: the first message, the reply with its call, the result, the reply, the second message.
  const third = checkMessages(events, 3);
  if (!third.ok) throw new Error(third.reason);
  const types = third.messages.map((m) => m.events.map((seq) => events.find((e) => e.seq === seq)!.type));
  expect(types).toEqual([["user_message"], ["assistant_message"], ["tool_result"], ["assistant_message"], ["user_message"]]);
}, 30_000);

test("the check fails on a record edited by hand to drop a message, naming the message, though every hash still verifies", async () => {
  const { id, path, events } = await session();
  const second = events.filter((e) => e.type === "user_message")[1]!;
  const edited = without(path, (e) => e.seq === second.seq);
  // The blocks and requests are untouched, so each request still rebuilds to its hash.
  const failures = checkRecord(edited);
  expect(failures).toHaveLength(1);
  expect(failures[0]!.index).toBe(3);
  expect(failures[0]!.reason).toContain("request message 5");
  expect(failures[0]!.reason).toContain("user text the record does not have");

  // `qm request` says so beside the verified hash, and fails.
  const reprinted = await box.run(["request", id, "3"], "", env);
  expect(reprinted.stderr).toContain("Verified: request 3 of 3");
  expect(reprinted.stderr).toContain("REBUILD CHECK FAILED for request 3");
  expect(reprinted.code).toBe(3);
  box.skipRebuildCheck("the record was edited by hand to fail it");
}, 30_000);

test("the check fails when a tool result is changed by hand, naming the record's event", async () => {
  const { path, events } = await session();
  const lines = readFileSync(path, "utf8").split("\n").filter(Boolean);
  const result = events.find((e) => e.type === "tool_result")!;
  const changed = lines.map((line) => {
    const event = JSON.parse(line);
    if (event.seq !== result.seq) return line;
    event.message.content = [{ type: "text", text: "something else" }];
    return JSON.stringify(event);
  });
  writeFileSync(path, changed.join("\n") + "\n");
  const failures = checkRecord(box.records()[0]!);
  expect(failures.map((f) => f.index)).toEqual([2, 3]);
  expect(failures[0]!.reason).toContain(`tool_result (seq ${result.seq})`);
  box.skipRebuildCheck("the record was edited by hand to fail it");
}, 30_000);

test("qm request reports the rebuild check beside the hash check", async () => {
  const { id } = await session();
  const reprinted = await box.run(["request", id, "2"], "", env);
  expect(reprinted.code).toBe(0);
  expect(reprinted.stderr).toContain("Verified: request 2 of 3");
  expect(reprinted.stderr).toContain("Rebuilt: each of request 2's 3 messages follows from the record's message events, one by one.");
}, 30_000);

test("a text-only Copilot tool result explains only notices attributable to its recorded images", () => {
  const image = { type: "image", data: "AA==", mimeType: "image/png" };
  const notice = "(tool image omitted: model does not support images)";
  const history = [
    { type: "session_start", provider: "copilot", wire: "openai-completions", model: "test" },
    { type: "assistant_message", message: { content: [{ type: "toolCall", id: "call_1", name: "render", arguments: {} }] } },
    { type: "tool_result", message: { toolCallId: "call_1", content: [image, image, { type: "text", text: "Rendered." }, image] } },
  ].map((event, seq) => ({ ...event, seq, time: "" }));
  const request = { type: "request", seq: 3, time: "", acceptsImages: false };
  const body = (content: string) => ({ messages: [
    { role: "assistant", tool_calls: [{ function: { name: "render", arguments: "{}" } }] },
    { role: "tool", content },
  ] });
  const sent = `${notice}\nRendered.\n${notice}`;
  expect(checkMessagesInBody([...history, request], 3, body(sent), true)).toMatchObject({
    ok: true, messages: [{ events: [1] }, { events: [2], tools: [{ seq: 2, toolCallId: "call_1" }] }],
  });
  expect(checkMessagesInBody([...history, request], 3, body(`${sent}\n${notice}`))).toMatchObject({ ok: false });
  for (const acceptsImages of [undefined, true, "false"]) {
    expect(checkMessagesInBody([...history, { ...request, acceptsImages }], 3, body(sent))).toMatchObject({ ok: false });
  }
});
