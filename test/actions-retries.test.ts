import { expect, test } from "bun:test";
import { ActionsRetries } from "../src/tools/actions-retries.ts";
import { Jobs, jobTool } from "../src/tools/job.ts";

const watch = 'gh run watch 123 --exit-status --interval 30 *> "watch.log"; exit $LASTEXITCODE';
const retry = "gh run rerun 123 --failed";
const inspect = "gh run view 123 --log-failed";

test("two failed watches for one run require log inspection before another retry", () => {
  const guard = new ActionsRetries();
  expect(guard.finished(watch, 1)).toBeUndefined();
  guard.check(retry);
  expect(guard.finished(retry + " && Start-Sleep 10; " + watch, 1)).toContain(inspect);
  expect(() => guard.check(retry)).toThrow(inspect);
  guard.check("gh run rerun 1234 --failed");
  guard.check('echo "gh run rerun 123"');
  guard.finished(inspect, 1);
  expect(() => guard.check(retry)).toThrow();
  guard.finished(inspect, 0);
  guard.check(retry);
});

test("a successful watch resets failures and ordinary shell errors never count", () => {
  const guard = new ActionsRetries();
  for (const cmd of [watch, "bun test", "gh run watch 123", "echo gh run watch 123 --exit-status"]) guard.finished(cmd, 1);
  guard.check(retry);
  guard.finished(watch, 0);
  guard.finished(watch, 1);
  guard.check(retry);
});

test("a failed background watch reports the same guidance as a foreground failure", async () => {
  const guard = new ActionsRetries();
  guard.finished(watch, 1);
  const jobs = new Jobs();
  jobs.adopt({ command: watch, startedAt: Date.now(), kill() {}, exited: Promise.resolve(1), onExit: code => guard.finished(watch, code) });
  const result = await jobTool(jobs).execute("poll", { id: 1, wait: 1 }, undefined);
  expect(JSON.stringify(result.content)).toContain(inspect);
  expect(() => guard.check(retry)).toThrow();
});
