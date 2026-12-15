import { expect, test } from "bun:test";
import { compareEfficiency } from "../src/eval/efficiency.ts";
import { filledCheck } from "../src/checks/config.ts";
import { DEFAULT_SETTINGS } from "../src/settings.ts";
import { totalsOf, type RunFile } from "../src/eval/run.ts";

function fixture(id: string, output: number): RunFile {
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.checks.list = [filledCheck({ name: "test", command: "bun test" })];
  return {
    format: 1, totals: totalsOf([]), id, suite: "fixtures", provider: "test", model: "test", paid: false,
    harness: { version: "test", commit: "a" }, settings: { trials: 3, permissionLevel: "yolo", keep: false },
    tasks: [{ name: "edit", hash: "hash", revision: "a", repo: "repo", folder: "edit", checks: "task", timeoutMinutes: 1 }],
    startedAt: "start", endedAt: "end", trials: [1, 2, 3].map(trial => ({
      sessionId: id + "-" + trial, why: "fixture", kept: false, filesChanged: 1, interventions: 0, startedAt: "start", task: "edit", taskHash: "hash", trial, outcome: trial === 3 ? "failed" : "completed", verified: trial !== 3,
      checks: [{ name: "test", required: true, outcome: trial === 3 ? "fail-new" : "pass" }],
      settings: structuredClone(settings), accounting: { models: ["test/test"], revision: "a", complete: true, retries: 0, workers: 1 }, requests: 2, unpriced: [], durationMs: 100,
      tokens: { input: 10, cacheRead: 20, cacheWrite: 1, output },
      cost: [{ provider: "test", unit: "credits", amount: output + 1, output, input: 1, cacheRead: 0, cacheWrite: 0 }],
    })),
  };
}

test("all attempts count per verified success, including failed work", () => {
  const a = fixture("a", 100), b = fixture("b", 60);
  const result = compareEfficiency(a, b, 0.4);
  expect(result.pass).toBe(true);
  expect(result.candidate).toMatchObject({ input: 93, workers: 3, outputPerVerified: 90, costPerVerified: 91.5 });
  b.trials[2]!.cost[0]!.amount = 500;
  b.trials[2]!.cost[0]!.input = 440;
  expect(compareEfficiency(a, b).pass).toBe(false);
});

test("cheaper failed work cannot pass; missing, estimated or incomparable evidence is inconclusive", () => {
  const a = fixture("a", 100), b = fixture("b", 30);
  b.trials[0]!.outcome = "regression";
  b.trials[0]!.verified = false;
  expect(compareEfficiency(a, b).pass).toBe(false);
  for (const change of [(r: RunFile) => r.trials.pop(), (r: RunFile) => r.trials[0]!.settings!.thinking = "off",
    (r: RunFile) => r.trials[0]!.accounting!.revision = "b", (r: RunFile) => r.trials[0]!.checks![0]!.outcome = "fail-new", (r: RunFile) => delete r.trials[0]!.accounting,
    (r: RunFile) => r.trials[0]!.accounting!.complete = false, (r: RunFile) => r.trials[0]!.unpriced.push("test"),
    (r: RunFile) => r.trials[0]!.cost[0]!.notional = true, (r: RunFile) => r.tasks[0]!.revision = "other"]) {
    const changed = fixture("c", 25);
    change(changed);
    expect(() => compareEfficiency(a, changed)).toThrow();
  }
});

test("a fallback or a missing required check cannot prove savings", () => {
  const a = fixture("a", 100), b = fixture("b", 30);
  b.trials[0]!.accounting!.models.push("test/cheap");
  expect(() => compareEfficiency(a, b)).toThrow("Unexpected model");
  b.trials[0]!.accounting!.models = ["test/cheap"];
  expect(() => compareEfficiency(a, b)).toThrow("Unexpected model");
  b.trials[0]!.accounting!.models = ["test/test"];
  for (const t of [...a.trials, ...b.trials]) t.settings!.checks.list.push(filledCheck({ name: "lint", command: "bun lint" }));
  expect(() => compareEfficiency(a, b)).toThrow("missing checks");
});

test("duplicate check names cannot reuse a single passing result", () => {
  const a = fixture("a", 100), b = fixture("b", 30);
  b.trials[0]!.checks![0]!.required = false;
  expect(() => compareEfficiency(a, b)).toThrow("missing checks");
  b.trials[0]!.checks![0]!.required = true;
  for (const t of [...a.trials, ...b.trials]) {
    t.settings!.checks.list.push(filledCheck({ name: "test", command: "bun lint" }));
    t.checks!.push({ name: "unrelated", required: true, outcome: "pass" });
  }
  expect(() => compareEfficiency(a, b)).toThrow("missing checks");
});

test("an efficiency trial must identify an independent session with complete prices", () => {
  const a = fixture("a", 100), b = fixture("b", 30);
  const duplicate = structuredClone(b);
  duplicate.trials[1] = { ...duplicate.trials[0]!, trial: 2 };
  expect(() => compareEfficiency(a, duplicate)).toThrow("session");
  for (const trial of [...a.trials, ...b.trials]) trial.cost[0]!.unit = "";
  expect(() => compareEfficiency(a, b)).toThrow("cost");
});
