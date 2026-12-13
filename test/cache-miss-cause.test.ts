/**
 * Why a request read less from cache than the one before it (`cacheMissCause`,
 * milestone seven's section 9), on request bodies as the Anthropic wire sends
 * them: the first part of the prefix that differs, or nothing, when the
 * provider no longer held the cache.
 */
import { expect, test } from "bun:test";
import { allRequests, bodyParts, cacheMissCause } from "../src/inspect.ts";

test("a missing cache count after a warm request is unknown, not a cache miss", () => {
  const events = [
    { type: "request", index: 1 },
    { type: "assistant_message", message: { usage: { input: 100, cacheRead: 900 } } },
    { type: "turn_usage", turn: 1 },
    { type: "request", index: 2 },
    { type: "assistant_message", message: { usage: { input: 1100 } } },
    { type: "turn_usage", turn: 2, cacheReported: false },
  ].map((event, seq) => ({ ...event, seq, time: new Date(seq).toISOString() }));
  expect(allRequests(events)[1]).toMatchObject({ cacheMiss: false, tokens: { cacheReported: false } });
  expect(allRequests(events.slice(0, -1))[1]?.cacheMiss).toBe(true);
});

const user = (text: string) => ({ role: "user", content: [{ type: "text", text }] });
const reply = (text: string) => ({ role: "assistant", content: [{ type: "text", text }] });
const result = (text: string) => ({ role: "user", content: [{ type: "tool_result", tool_use_id: "call_1", content: text }] });

const before = {
  model: "claude-sonnet-4-5",
  system: [{ type: "text", text: "You are a coding agent." }],
  tools: [{ name: "read", description: "Read a file.", input_schema: { type: "object" } }],
  messages: [user("read the notes"), reply("Reading."), result("first line")],
};
const next = (changes: Record<string, unknown> = {}) => ({ ...before, messages: [...before.messages, reply("Read it."), user("again")], ...changes });
const partsOf = (body: unknown) => bodyParts(body).map((part, position) => ({ position, category: part.category, item: part.item }));
const cause = (after: Record<string, any>, idleMs?: number) => cacheMissCause(before, after, 3, partsOf(after), idleMs);

test("a model switch is the cause, whatever else changed with it", () => {
  const found = cause(next({ model: "claude-haiku-4-5", tools: [] }));
  expect(found).toMatchObject({ against: 3, what: "model" });
  expect(found.text).toBe("What changed first against request 3: the model. A model keeps its own cache, so a switch starts over.");
});

test("a changed tool definition is the cause, before the system prompt and the messages", () => {
  const tools = [{ ...before.tools[0]!, description: "Read a file, or a range of its lines." }];
  const found = cause(next({ tools, system: [{ type: "text", text: "Other." }] }));
  expect(found.what).toBe("tools");
  expect(found.text).toContain("What changed first against request 3: the tool definitions.");
});

test("a changed system prompt is the cause when the tools are the same", () => {
  const found = cause(next({ system: [{ type: "text", text: "You are a careful coding agent." }] }));
  expect(found.what).toBe("system");
  expect(found.text).toContain("the system prompt");
});

test("an edited message is named with its part in the request", () => {
  const messages = [before.messages[0], before.messages[1], result("[masked]"), reply("Read it."), user("again")];
  const found = cause(next({ messages }));
  // Parts: 0 the system prompt, 1 the tool definitions, then the messages; the third message is part 4.
  expect(found).toMatchObject({ what: "message", part: 4 });
  expect(found.text).toBe("What changed first against request 3: message 3, part 4 (tool result). The cache holds only what comes before it.");
});

test("the cache marker moving to the newest message is not a change", () => {
  const marked = { ...before, messages: [before.messages[0], before.messages[1], { role: "user", content: [{ ...result("first line").content[0], cache_control: { type: "ephemeral" } }] }] };
  expect(cacheMissCause(marked, next(), 3, partsOf(next())).what).toBe("nothing");
});

test("a message no longer sent is named without a part", () => {
  const found = cause(next({ messages: [user("a summary of the session so far")] }));
  expect(found.what).toBe("message");
  expect(found.part).toBe(2);
  const shorter = cause({ ...before, messages: before.messages.slice(0, 2) });
  expect(shorter).toMatchObject({ what: "message" });
  expect(shorter.part).toBeUndefined();
  expect(shorter.text).toContain("message 3 (no longer sent)");
});

test("with nothing changed the cache cause is uncertain, and the time between the two requests is told", () => {
  const found = cause(next(), 7 * 60_000 + 12_000);
  expect(found).toMatchObject({ against: 3, what: "nothing", idleMs: 432_000 });
  expect(found.text).toBe("Nothing in the prefix changed against request 3. The provider may have expired or evicted the cache, or the prefix may be too short to cache. 7 minutes passed between the two requests.");
  expect(cause(next(), 42_000).text).toContain("42 seconds passed");
  expect(cause(next()).text).toBe("Nothing in the prefix changed against request 3. The provider may have expired or evicted the cache, or the prefix may be too short to cache.");
});
