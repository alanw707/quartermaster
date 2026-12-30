import { expect, test } from "bun:test";
import { Jobs } from "../src/tools/job.ts";
import { activityAlert, jobOutcome } from "../ui/state/activity-outcomes.ts";

async function finish(jobs: Jobs, command: string, code: number | undefined, startedAt = Date.now()) {
  jobs.adopt({ command, startedAt, exited: code === undefined ? Promise.reject(new Error("lost")) : Promise.resolve(code), kill() {} });
  await Bun.sleep(0);
}

test("only a later matching success resolves a failure, without rewriting its exit", async () => {
  const jobs = new Jobs();
  const prefix = "echo same\n" + " ".repeat(17000);
  await finish(jobs, prefix + "a", 3);
  await finish(jobs, prefix + "b", 0);
  await finish(jobs, prefix + "a", 0, 0);
  expect(activityAlert(jobs.snapshot(), 0)).toBe("1 failed");
  const end = jobs.beginGoal("other");
  await finish(jobs, prefix + "a", 0);
  end();
  expect(activityAlert(jobs.snapshot(), 0)).toBe("1 failed");
  await finish(jobs, prefix + "a", 0);
  expect(activityAlert(jobs.snapshot(), 0)).toBeUndefined();
  expect(jobs.snapshot()[0]).toMatchObject({ exitCode: 3, resolved: true });
  expect(jobOutcome(jobs.snapshot()[0]!)).toContain("resolved");
});

test("unknown and stopped exits are distinct from failures; a foreground success clears only the matching failure", async () => {
  const jobs = new Jobs();
  await finish(jobs, "check", 1);
  await finish(jobs, "unknown", undefined);
  const stopped = { ...jobs.snapshot()[0]!, stopped: true };
  expect(jobOutcome(stopped)).toBe("Stopped");
  expect(activityAlert([...jobs.snapshot(), stopped], 1)).toBe("2 failed · 1 unknown");
  jobs.succeeded("check", Date.now());
  expect(activityAlert(jobs.snapshot(), 0)).toBe("1 unknown");
  expect(jobOutcome(jobs.snapshot()[1]!)).toBe("Exit unknown");
});
