import { expect, test } from "bun:test";
import { callFailure, discovery, matchesAnswer, matchesFile, passesGate } from "../scripts/eval-luna.ts";

test("Luna reports wrong tools separately from batches without echoing arbitrary model text", () => {
  expect(callFailure([])).toBe("missing read");
  expect(callFailure(["read"])).toBeUndefined();
  expect(callFailure(["ls"])).toBe("wrong tool: ls");
  expect(callFailure(["read", "grep"])).toBe("multiple calls: read,grep");
  expect(callFailure(["read", "read"])).toBe("multiple calls: read,read");
  expect(callFailure(["private text"])).toBe("wrong tool: unknown");
});

test("Luna rejects cheaper early failures, incomplete runs and higher cost", () => {
  const plain = { trials: 9, passed: 9, tokens: 23600, estimatedUSD: 0.00218016 };
  const explorer = { trials: 9, passed: 6, tokens: 10318, estimatedUSD: 0.0011498 };
  expect(passesGate(plain, explorer)).toBe(false);
  const complete = { ...explorer, passed: 9 };
  expect(passesGate(plain, complete)).toBe(true);
  expect(passesGate(plain, { ...complete, trials: 8 })).toBe(false);
  expect(passesGate(plain, { ...complete, estimatedUSD: 0.003 })).toBe(false);
  expect(passesGate(plain, { ...complete, tokens: plain.tokens })).toBe(false);
});

test("Luna comparison accepts equivalent fixture paths but not another file", () => {
  for (const path of ["flow.js", "./flow.js", "C:/fixture/flow.js", "C:\\fixture\\flow.js"]) expect(matchesFile(path, "flow.js")).toBe(true);
  for (const path of ["../flow.js", "other/flow.js", "C:/elsewhere/flow.js", undefined]) expect(matchesFile(path, "flow.js")).toBe(false);
});

test("Luna comparison scores the answer, not a citation, conflicting choices or a substring", () => {
  for (const text of ["amber", "`amber`", "Answer: 'amber'.\nflow.js:1", "flow.js:1\nAnswer: amber"]) expect(matchesAnswer(text, "amber")).toBe(true);
  for (const text of ["limit.js:6", "Answer: 16", "Answer: 6 or 7", "Answer: 6\nAnswer: 7", "Answer: 5\nlimit.js:6"]) expect(matchesAnswer(text, "6")).toBe(false);
});

test("one initial discovery can list the fixture but never its contents or another folder", () => {
  const ls = { name: "ls", arguments: {} };
  const find = { name: "find", arguments: { pattern: "**/*.js" } };
  const lookup = (step: number, ...calls: { name: string; arguments: Record<string, unknown> }[]) => discovery(step, calls, "flow.js", "secret");
  expect(lookup(0, ls)).toBe("flow.js  6 bytes");
  expect(lookup(0, find)).toBe("flow.js");
  expect(lookup(0, { name: "find", arguments: { pattern: "*.ts" } })).toContain("No paths match");
  expect(lookup(1, find)).toBeUndefined();
  expect(lookup(0, ls, find)).toBeUndefined();
  expect(lookup(0, { name: "ls", arguments: { path: ".." } })).toBeUndefined();
  expect(lookup(0, { name: "shell", arguments: {} })).toBeUndefined();
});
