import { expect, test } from "bun:test";
import { estimateRequest } from "../src/context/masking.ts";
import { IMAGE_TOKENS, sizedJson } from "../src/context/size.ts";
import { messageCharacters } from "../src/cost.ts";

test("screenshot encoding length cannot trigger context pressure", () => {
  const message = (data: string) => ({ role: "user", content: [{ type: "text", text: "hello" }, { type: "image", data, mimeType: "image/png" }] });
  const large = message("A".repeat(500_000));
  expect(estimateRequest([large], 50)).toBe(estimateRequest([message("AAAA")], 50));
  expect(messageCharacters(large)).toBe(5 + IMAGE_TOKENS * 4);
  expect(messageCharacters(large, 0)).toBe(5);
  expect(estimateRequest([large], 50)).toBeLessThan(IMAGE_TOKENS + 100);
});

test("local tool metadata does not inflate context or hide the tool result", () => {
  const message = { role: "toolResult", content: [{ type: "text", text: "found" }] };
  const withDetails = { ...message, details: { raw: "a".repeat(100_000) } };
  expect(estimateRequest([withDetails], 0)).toBe(estimateRequest([message], 0));
  expect(estimateRequest([message], 0)).toBeGreaterThan(estimateRequest([], 0));
});

test("opaque reasoning and signatures are preserved on the wire but do not inflate local counts", () => {
  const signature = "opaque".repeat(10_000);
  const reasoning = { type: "reasoning", summary: ["visible"], encrypted_content: signature };
  const sized = sizedJson(reasoning);
  expect(sized.opaque).toBe(true);
  expect(JSON.parse(sized.json)).toEqual({ type: "reasoning", summary: ["visible"] });
  expect(reasoning.encrypted_content).toBe(signature);
  const message = { role: "assistant", content: [{ type: "thinking", thinking: "visible", thinkingSignature: signature }] };
  expect(estimateRequest([message], 0)).toBeLessThan(50);
  expect(sizedJson({ arguments: { signature, encrypted_content: signature } }).opaque).toBe(false);
});

test("image blocks on all three wires are weighted separately from text", () => {
  const url = "data:image/png;base64," + "B".repeat(9000);
  for (const block of [{ type: "input_image", image_url: url }, { type: "image_url", image_url: { url } }, { type: "image", source: { type: "base64", data: url } }]) {
    const sized = sizedJson({ content: [block, block, { type: "text", text: "keep" }] });
    expect(sized.images).toBe(2);
    expect(sized.json).toContain("keep");
    expect(sized.json).not.toContain(url);
  }
  expect(sizedJson([{ type: "text", text: url }]).json).toContain(url);
});

test("protocol-shaped arguments, outputs and schemas stay literal", () => {
  const data = { items: [{ type: "image", data: "x" }, { type: "text", textSignature: "x".repeat(40000) }] };
  const body = { tools: [data], messages: [{ role: "assistant", content: [{ type: "toolCall", arguments: data }] }] };
  expect(sizedJson(body)).toEqual({ json: JSON.stringify(body), images: 0, opaque: false });
  expect(estimateRequest(body.messages, 0)).toBeGreaterThan(10_000);
  const nested = { messages: [{ role: "user", content: [{ type: "tool_result", content: [{ type: "image", data: "abc" }] }] }] };
  expect(sizedJson(nested).images).toBe(1);
});

test("evidence references smaller identical results only while the original remains visible", async () => {
  const { repeatedResults } = await import("../src/context/masking.ts");
  const read = (id: string, args: object, hash = "abc", rule = "whole", name = "read") => [
    { role: "assistant", content: [{ type: "toolCall", name, id, arguments: args }] },
    { role: "toolResult", toolName: name, toolCallId: id,
      details: { shown: { sha256: hash, chars: 800, path: "/a", rule } },
      content: [{ type: "text", text: "x".repeat(800) }] }
  ];
  const first = read("1", { path: "a", offset: 1 });
  const args = { offset: 1, path: "a" };
  const same = [...first, ...read("2", args)];
  expect(repeatedResults(same, new Map()).size).toBe(0);
  expect([...repeatedResults(same, new Map(), true).keys()]).toEqual(["2"]);
  expect(repeatedResults(same, new Map([["1", "masked"]]), true).size).toBe(0);
  for (const next of [read("2", args, "changed"), read("2", args, "abc", "head"), read("2", { ...args, offset: 2 })]) {
    expect(repeatedResults([...first, ...next], new Map(), true).size).toBe(0);
  }
  const writes = ["1", "2"].flatMap(id => read(id, args, "abc", "whole", "write"));
  expect(repeatedResults(writes, new Map(), true).size).toBe(0);
});

test("cache decisions recognise recorded wire providers and reset on model changes", async () => {
  const { planMasks } = await import("../src/context/strategy.ts");
  const { repeatedResults } = await import("../src/context/masking.ts");
  const call = (id: string) => ({ type: "toolCall", name: "read", id, arguments: { path: "a" } });
  const result = (toolCallId: string) => ({ role: "toolResult", toolName: "read", toolCallId,
    details: { shown: { sha256: "abc", chars: 24000, path: "/a", rule: "whole" } },
    content: [{ type: "text", text: "x".repeat(24000) }] });
  for (const [provider, wire] of [["copilot", "github-copilot"], ["codex", "openai-codex"]]) {
    const messages = [{ role: "assistant", content: [call("1")] }, result("1"),
      { role: "assistant", provider: wire, model: "gpt-5", usage: { cacheRead: 40000, input: 100, cacheWrite: 0 },
        content: [call("2"), { type: "text", text: "x".repeat(150000) }] }, result("2")];
    const input = { messages, masks: new Map(), summary: null, fixedChars: 0, limit: 100000, provider, model: "gpt-5" };
    const policy = { contextShare: 0.3, keep: 1 };
    expect(planMasks(input, policy)).toBeNull();
    expect(planMasks({ ...input, model: "another" }, policy)?.toolCallIds).toEqual(["1"]);
    expect(repeatedResults(messages, new Map()).has("2")).toBe(true);
    expect(repeatedResults(messages, new Map([["1", "masked"]])).size).toBe(0);
    expect(repeatedResults(messages.slice(2), new Map()).size).toBe(0);
  }
});
