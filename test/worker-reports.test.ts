import { test, expect } from "bun:test";
import { combineReports, parseModelSpec, readJobs } from "../src/workers/jobs.ts";
import { WorkerProgress } from "../src/workers/progress.ts";

test("jobs are read and checked: 1 to 4, each with a brief, read-only", () => {
  // What a job leaves out stays out, for its agent or the defaults to say.
  expect(readJobs({ jobs: [{ brief: "x", model: " anthropic/m " }] })).toEqual([{ brief: "x", model: "anthropic/m" }]);
  expect(() => readJobs({ jobs: [] })).toThrow("1 to 4 jobs");
  expect(() => readJobs({ jobs: Array(5).fill({ brief: "x" }) })).toThrow("1 to 4 jobs");
  expect(() => readJobs({ jobs: [{ brief: " " }] })).toThrow("Job 1 has no brief.");
  expect(() => readJobs({ jobs: [{ brief: "x", access: "admin" }] })).toThrow('access "admin"');
  expect(readJobs({ jobs: [{ brief: "x", access: "write", files: ["a.ts"], timeLimitMinutes: 5, tokenLimit: 1000 }] })).toEqual([
    { brief: "x", access: "write", files: ["a.ts"], timeLimitMinutes: 5, tokenLimit: 1000 },
  ]);
  expect(() => readJobs({ jobs: [{ brief: "x", tokenLimit: 0 }] })).toThrow("tokenLimit must be a number above 0");
  expect(() => readJobs({ jobs: [{ brief: "x", agent: "explorer", tokenLimit: 0.5 }] })).toThrow("Job 1: tokenLimit");
});

test("a model is provider/model, the model id after the first slash", () => {
  expect(parseModelSpec("copilot/openai/gpt-5")).toEqual({ provider: "copilot", model: "openai/gpt-5" });
  expect(parseModelSpec("claude-sonnet-4-5")).toEqual({ problem: '"claude-sonnet-4-5" is not provider/model, such as anthropic/claude-sonnet-4-5' });
  expect("problem" in parseModelSpec("openai/gpt-5")).toBe(true);
});

test("reports combine under one heading per job, a job without a reply saying why", () => {
  expect(
    combineReports([
      { job: 1, sessionId: "s1", provider: "anthropic", model: "m", reply: "Found it.\n" },
      { job: 2, provider: "anthropic", model: "m", problem: "The worker could not start: no credentials" },
    ]),
  ).toBe("## Job 1 of 2 (worker s1, anthropic/m)\n\nFound it.\n\n## Job 2 of 2 (no worker, anthropic/m)\n\n(The worker gave no reply.)\n\n(The worker could not start: no credentials)");
});

test("a shell result does not establish command success", () => {
  const progress = new WorkerProgress();
  const result = { type: "tool_result", toolCallId: "c", name: "shell", text: "exit 1", isError: false } as const;
  progress.observe(result);
  expect(progress.summary()).toContain("shell returned");
  progress.observe({ ...result, backgroundJob: { id: 1, running: true } });
  expect(progress.summary()).toContain("running in background");
});
