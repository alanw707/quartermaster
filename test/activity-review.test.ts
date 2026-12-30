import { expect, test } from "bun:test";
import { activityReview } from "../src/activity-review.ts";

test("retro counts terminal outcomes once and offers automation without exposing commands or output", () => {
  const command = { type: "tool_call", name: "shell", arguments: { command: "private command" } };
  const review = activityReview([
    command, command,
    { type: "job_outcome", job: 1, exitCode: 3 },
    { type: "job_outcome", job: 1, exitCode: 3, resolved: true },
    { type: "tool_result", message: { toolName: "job", details: { job: 1, running: false, exitCode: 3 } } },
    { type: "session_resumed" },
    { type: "job_outcome", job: 1, stopped: true },
    { type: "job_outcome", job: 2 },
    { type: "job_outcome", job: 3, exitCode: 1 },
    { type: "check_run", exitCode: 1, output: "private output" },
    { type: "tool_result", message: { isError: true } },
  ].map((event, seq) => ({ ...event, seq, time: "" })));
  expect(review).toContain("Job exceptions: 4. #2 resolved, #6 stopped, #7 unknown, #8 failed");
  expect(review).toContain("Tool/check failures: 2. #9, #10");
  expect(review).toContain("Repeated shell commands: 1. #0 ×2");
  expect(review).not.toContain("private");
  expect(activityReview([])).toContain("deterministic script");
});
