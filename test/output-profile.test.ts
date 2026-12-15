import { expect, test } from "bun:test";
import { outputProfile, treeOutput } from "../src/output-profile.ts";
import type { SessionEvent } from "../src/record.ts";

function record(...events: { type: string; [key: string]: unknown }[]): SessionEvent[] {
  return events.map((event, seq) => ({ ...event, seq, time: "" }));
}

test("output profile separates reported and mixed turns, including failures without inventing usage", () => {
  const profile = outputProfile(record(
    { type: "turn_usage", tokens: { output: 41 }, countedLocally: false },
    { type: "request_failed" }, { type: "request_retry" },
    { type: "turn_usage", tokens: { output: 11 }, countedLocally: true },
    { type: "assistant_message", message: { content: [{ type: "text", text: "in progress" }] } },
  ));
  expect(profile).toMatchObject({ reported: 41, outputWithLocalEstimates: 11, localTurns: 1, failedRequests: 1, retries: 1 });
  expect(outputProfile([]).reported).toBe(0);
});

test("serialized edit subsets reconcile without duplicating calls or exposing content", () => {
  const args = [
    { path: "secret", oldText: "a\nb", newText: "" },
    { op: "edit", oldText: "x", newText: '"' },
    { op: "write", content: "new" },
    { oldText: "not an edit", newText: "ignore" },
  ];
  const calls = ["edit", "file", "file", "other"].map((name, i) => ({ type: "toolCall", name, arguments: args[i] }));
  const profile = outputProfile(record(
    { type: "assistant_message", message: { content: [null, ...calls, { type: "thinking", thinking: "secret" }, { type: "text", text: "ok" }] } },
    { type: "tool_call", arguments: args[0] }, { type: "tool_result", text: "secret" },
  ));
  const size = args.reduce((n, value) => n + JSON.stringify(value).length, 0);
  expect(profile).toMatchObject({ edits: 2, calls: 4 });
  expect(profile.chars).toEqual({ text: 2, arguments: size, oldText: 5, replacement: 5, otherArguments: size - 10 });
  expect(JSON.stringify(profile)).not.toContain("secret");
});

test("counts shared edit edges once without counting blank lines or matching interior lines", () => {
  const edit = (oldText: string, newText: string) => ({ type: "toolCall", name: "edit", arguments: { oldText, newText } });
  const content = [
    edit("a\r\nb\r\nc", "a\r\nchanged\r\nc"),
    edit("a\n\nb", "a\n\nb"),
    edit("x\nshared\ny", "z\nshared\nn"),
    edit("a\na", "a"),
  ];
  expect(outputProfile(record({ type: "assistant_message", message: { content } })).repeatedLines).toBe(5);
});

test("tree output includes nested workers once, even for unpriced turns with local estimates", () => {
  const session = (depth: number, output: number, countedLocally = false) => ({ depth, turns: [{
    turn: 1, tokens: { input: 100, cacheRead: 10, cacheWrite: 0, output },
    countedLocally, cacheUnreported: false, cost: null, costText: "unknown",
  }] });
  expect(treeOutput([session(0, 20), session(1, 30), session(2, 40, true)]))
    .toEqual({ chief: 20, workers: 70, total: 90, localTurns: 1 });
});
