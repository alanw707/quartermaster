import { afterEach, expect, test } from "bun:test";
import { basename } from "node:path";
import { startFakeCodex, loginToFakeCodex } from "./fake-codex.ts";
import { startFakeCopilot } from "./fake-copilot.ts";
import type { Script } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";
import { sha256 } from "../src/requests.ts";

/**
 * The Inspector on the wire formats other than the Anthropic API's: chat
 * completions and Anthropic messages through Copilot, and responses through
 * Codex. The same tool-loop turn is run on each, and the same parts come out.
 */

let box: Sandbox | undefined;
let core: Served | undefined;
let stopFake: (() => Promise<void>) | undefined;

afterEach(async () => {
  await core?.stop();
  core = undefined;
  await stopFake?.();
  box?.cleanup();
});

const toolLoop = (second: Partial<Script> = {}): Script[] => [
  { chunks: ["Reading."], toolUse: { id: "call_1", name: "read", input: { path: "notes.txt" } }, usage: { input: 1000, output: 20, cacheRead: 0 } },
  { chunks: ["Read it."], usage: { input: 100, output: 10, cacheRead: 1000 }, ...second },
];

async function inspectBoth(run: (box: Sandbox) => Promise<void>) {
  box = sandbox();
  await Bun.write(`${box.work}/notes.txt`, "first line\nsecond line\n");
  await run(box);
  const id = basename(box.recordFiles()[0]!, ".jsonl");
  core = await serve(box);
  return [await core.json(`/api/sessions/${id}/requests/1`), await core.json(`/api/sessions/${id}/requests/2`)];
}

const shape = (inspection: any) => inspection.parts.map((p: any) => [p.category, p.change]);

function expectSystemParity(inspection: any, bytes: Uint8Array, text: unknown) {
  const part = inspection.parts[0];
  expect(inspection.hash).toBe(sha256(bytes));
  expect(part.text).toBe(text);
  // The role and rules lead; the persona follows them.
  expect(part.breakdown[0].text).toStartWith("You are an autonomous coding agent.");
  expect(part.breakdown[1]).toMatchObject({ category: "persona", text: expect.stringContaining("Work as a pragmatic, senior software engineer.") });
  expect(part.breakdown.reduce((sum: number, section: any) => sum + section.estimatedTokens, 0)).toBe(part.estimatedTokens);
  expect(part.breakdown.reduce((sum: number, section: any) => sum + section.cachedTokens, 0)).toBe(part.cachedTokens);
}
const TOOL_LOOP_SHAPE = [
  ["system_prompt", "same"],
  ["tool_definitions", "same"],
  ["user_message", "same"],
  ["model_reply", "new"],
  ["tool_result", "new"],
];

test("chat completions (Copilot's GPT models): the system message is the system prompt, and a tool message is a tool result", async () => {
  const fake = startFakeCopilot();
  stopFake = fake.stop;
  // gpt-4.1 goes by chat completions; the second response says nothing about cached tokens.
  fake.chat.script(...toolLoop({ noCachedCounts: true }));
  const [first, second] = await inspectBoth(async (box) => {
    await box.run(["login", "copilot"], "", fake.env);
    expect((await box.run(["run", "--provider", "copilot", "--model", "gpt-4.1"], "read the notes\n", fake.env)).code).toBe(0);
  });

  expect(first).toMatchObject({ verified: true, wire: "openai-completions" });
  expect(shape(second)).toEqual(TOOL_LOOP_SHAPE);
  const captured = fake.chat.requests[1]!;
  expect(captured.json.messages.filter((m: any) => m.role === "system" || m.role === "developer")).toEqual([
    { role: "system", content: second.parts[0].text },
  ]);
  expectSystemParity(second, captured.bytes, captured.json.messages[0].content);
  expect(second.parts[2].text).toBe("read the notes");
  expect(second.parts[4].text).toBe("first line\nsecond line\n");
  expect(second.split).toMatchObject({ basis: "reported", total: 1100 });
  // The turn had a response without a cached-token count: the cache is not reported, which is not "none".
  expect(second.cache).toEqual({ reported: false, label: "cached tokens not reported" });
  // The request list says the same of that turn's requests, so its cache cells read "not reported", not 0.
  const list = await core!.json(`/api/sessions/${basename(box!.recordFiles()[0]!, ".jsonl")}/requests`);
  expect(list.requests.map((r: any) => r.tokens.cacheReported)).toEqual([false, false]);
}, 30_000);

test("Anthropic messages through Copilot (Claude models)", async () => {
  const fake = startFakeCopilot();
  stopFake = fake.stop;
  fake.chat.script(...toolLoop());
  const [first, second] = await inspectBoth(async (box) => {
    await box.run(["login", "copilot"], "", fake.env);
    expect((await box.run(["run", "--provider", "copilot", "--model", "claude-sonnet-4.6"], "read the notes\n", fake.env)).code).toBe(0);
  });

  expect(first).toMatchObject({ verified: true, wire: "anthropic-messages" });
  expect(shape(second)).toEqual(TOOL_LOOP_SHAPE);
  expect(second.parts[4].text).toBe("first line\nsecond line\n");
  expect(second.cache).toMatchObject({ reported: true, cachedReadTokens: 1000 });
  expect(second.parts.reduce((sum: number, p: any) => sum + p.estimatedTokens, 0)).toBe(1100);
}, 30_000);

test("responses (Codex): instructions are the system prompt, a function call is the model's reply, its output a tool result", async () => {
  const fake = startFakeCodex();
  stopFake = fake.stop;
  fake.chat.script(...toolLoop());
  const [first, second] = await inspectBoth(async (box) => {
    expect((await loginToFakeCodex(box, fake)).code).toBe(0);
    expect((await box.run(["run", "--provider", "codex", "--model", "gpt-5.4"], "read the notes\n", fake.env)).code).toBe(0);
  });

  expect(first).toMatchObject({ verified: true, wire: "openai-responses" });
  const { encode } = await import("gpt-tokenizer/encoding/o200k_base");
  const tools = fake.chat.requests[0]!.json.tools;
  expect(first.split.label).toContain("o200k_base");
  for (const inspection of [first, second]) {
    expect(inspection.parts[0].localTokens).toBe(encode(first.parts[0].text).length);
    expect(inspection.parts[1].localTokens).toBe(encode(JSON.stringify(tools)).length);
    expect(inspection.parts.reduce((sum: number, p: any) => sum + p.estimatedTokens, 0)).toBe(inspection.split.total);
  }
  const definitions = box!.records()[0]!.find(event => event.type === "session_start")!.tools as any[];
  expect(tools.map(({ type, name, description, parameters }: any) => ({ type, name, description, parameters })))
    .toEqual(definitions.map(({ name, description, parameters }) => ({ type: "function", name, description, parameters })));
  expect(new Set(tools.map((t: any) => t.name)).size).toBe(tools.length);
  expect(tools.find((t: any) => t.name === "read").parameters.required).toEqual(["path"]);
  expect(second.parts.slice(0, 2).map((p: any) => p.hash)).toEqual(first.parts.slice(0, 2).map((p: any) => p.hash));
  // The reply's text and its function call are two input items.
  expect(shape(second)).toEqual([...TOOL_LOOP_SHAPE.slice(0, 4), ["model_reply", "new"], ["tool_result", "new"]]);
  const captured = fake.chat.requests[1]!;
  expect(captured.json.input.some((item: any) => item.role === "system" || item.role === "developer")).toBe(false);
  expectSystemParity(second, captured.bytes, captured.json.instructions);
  expect(second.parts[3].text).toBe("Reading.");
  expect(second.parts[4].text).toContain('"name": "read"');
  expect(second.parts[5].text).toBe("first line\nsecond line\n");
  expect(second.cache).toMatchObject({ reported: true, cachedReadTokens: 1000 });
}, 30_000);
