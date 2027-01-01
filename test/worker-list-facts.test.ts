import { expect, test } from "bun:test";
import type { SessionEvent } from "../src/record.ts";
import { reviewDecision, workerOutcome, workerFact, workerFacts } from "../src/workers/list-facts.ts";

const event = (type: string, fields: Record<string, unknown>): SessionEvent => ({ type, seq: 1, time: "", ...fields });

test("raw and indexed decisions keep conflicting changes open", () => {
  for (const results of [["conflict"], ["applied", "conflict"], ["skipped"], []]) {
    const decision = event("worker_accepted", { workerId: "x", files: results.map(result => ({ result })) });
    expect(reviewDecision(decision)).toBeUndefined();
    expect(reviewDecision(workerFact(decision)!)).toBeUndefined();
  }
  expect(workerOutcome(event("worker_report", {}), "interrupt")).toBe("stopped");
  expect(workerOutcome(event("worker_report", { cancelled: true }))).toBe("stopped");
  expect(workerOutcome(event("worker_report", { failed: true }))).toBe("failed");
});

test("the list counts only reviewed workers and does not index report or file content", () => {
  const decisions = [
    event("worker_accepted", { workerId: "ok", files: [{ result: "applied", before: "private" }] }),
    event("worker_accepted", { workerId: "partial", files: [{ result: "applied" }, { result: "conflict" }] }),
    event("worker_discarded", { workerId: "removed" }),
  ];
  const indexed = decisions.map(e => workerFact(e)!);
  expect(JSON.stringify(indexed)).not.toContain("private");
  expect(workerFacts(indexed, false)).toEqual({ reviewedWorkers: ["ok", "removed"] });
  expect(workerFacts(decisions, false)).toEqual(workerFacts(indexed, false));
  const legacy = event("worker_report", { text: "private" });
  expect(workerFacts([legacy], true)).toEqual({});
  const report = workerFact({ ...legacy, changedFiles: 2, failed: true })!;
  expect(JSON.stringify(report)).not.toContain("private");
  expect(workerFacts([report], true)).toEqual({ changedFiles: 2, failed: true });
});

test("a successful reply clears a prior session failure without indexing message contents", () => {
  const error = event("assistant_message", { message: { stopReason: "error", content: "private" } });
  const success = event("assistant_message", { message: { stopReason: "stop" } });
  expect(workerFacts([error], false).failed).toBe(true);
  expect(JSON.stringify(workerFact(error))).not.toContain("private");
  expect(workerFacts([workerFact(error)!, workerFact(success)!], false)).toEqual({});
});
