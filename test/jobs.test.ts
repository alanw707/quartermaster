import { expect, test } from "bun:test";
import { Jobs, jobPurpose, jobTool, MAX_JOBS } from "../src/tools/job.ts";
import { chooseShell, shellTool } from "../src/tools/shell.ts";
import { startFakeProvider } from "./fake-provider.ts";
import { eventually, sandbox } from "./harness.ts";

/**
 * Milestone seven, ticket 05: a command still running at its timeout runs on
 * as a job, the `job` tool asks after it, and jobs end with the session.
 */

test("activity retains observed counts across split output and preview eviction", () => {
  const jobs = new Jobs();
  const end = Promise.withResolvers<number>();
  const job = jobs.adopt({ command: "bun test", startedAt: 12, exited: end.promise, kill() {}, initialOutput: "47 pa" })!;
  expect(jobs.snapshot()[0]?.passed).toBeUndefined();
  job.heard("ss\r\n5 fail\n");
  job.heard("unrelated output".repeat(100));
  expect(jobs.snapshot()[0]).toMatchObject({ passed: 47, failed: 5, startedAt: 12, endedAt: undefined });
  expect(jobs.snapshot()[0]?.lastOutputAt).toBeGreaterThan(12);
  end.resolve(0);
});

const shell = chooseShell("powershell")!;
const text = (result: any): string => result.content[0].text.replaceAll("\r", "");

/** Whether a process is still there. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test("activity summaries use the purpose of a whole script, even when its first line is not useful", () => {
  expect(jobPurpose("$env:QM_CLI = 'qm.exe'\nbun run typecheck && bun test test/ui-composer.test.ts")).toBe("Run the tests");
  expect(jobPurpose("bun run build:app")).toBe("Build the project");
  expect(jobPurpose("bun test; git push --force")).toBe("Push the commits");
  expect(jobPurpose("echo arbitrary")).toBe("Shell task");
});

test("a background command is named by the summary its call gave, else by what the script looks like", async () => {
  const jobs = new Jobs();
  const run = { startedAt: Date.now(), exited: Promise.resolve(0), kill: () => {} };
  jobs.adopt({ ...run, command: "bun test", summary: " Run the\n tests " });
  jobs.adopt({ ...run, command: "bun test", summary: " " });
  expect(jobs.snapshot().map((job) => job.purpose)).toEqual(["Run the tests", "Run the tests"]);
});

test("a command past its timeout keeps running as a job; job with wait returns its exit code and the output since", async () => {
  const jobs = new Jobs();
  const run = shellTool({ cwd: process.cwd() }, shell, {}, jobs);
  const job = jobTool(jobs);

  const started = Date.now();
  const result = await run.execute("call", { summary: "", command: "'one'; Start-Sleep 10; 'two'; exit 3", timeout: 5 }, undefined);
  // Back at the timeout, not at the command's end, and not as an error. The
  // allowance includes PowerShell startup while every command is streamed on stdin.
  expect(Date.now() - started).toBeLessThan(9000);
  expect(text(result)).toStartWith("The command is still running after 5 seconds, its timeout, and runs on as job 1.");
  expect(text(result)).toContain("one");
  expect(text(result)).not.toContain("two");
  expect(result.details).toEqual({ job: 1 });

  // Asked at once, it is still running and has printed nothing new.
  const early = await job.execute("call", { id: 1 }, undefined);
  expect(text(early)).toMatch(/^Job 1 \('one'; Start-Sleep 10; 'two'; exit 3\): still running after \d+ s\.\n\n\(no new output\)$/);
  expect(early.details).toEqual({ job: 1, running: true, quietPoll: true });

  // Waited for, it ends: the exit code, and only what came since the timeout.
  const done = await job.execute("call", { id: 1, wait: 30 }, undefined);
  expect(text(done)).toMatch(/: exit code 3 after \d+ s\.\n\ntwo\n$/);
  expect(done.details).toEqual({ job: 1, running: false, exitCode: 3 });

  // Asked again, it has nothing new, and still says how it ended.
  const again = await job.execute("call", { id: 1 }, undefined);
  expect(text(again)).toMatch(/: exit code 3 after \d+ s\.\n\n\(no new output\)$/);
}, 30_000);

test("a wait shorter than the command comes back with it still running; stop ends it", async () => {
  const jobs = new Jobs();
  const run = shellTool({ cwd: process.cwd() }, shell, {}, jobs);
  const job = jobTool(jobs);
  await run.execute("call", { summary: "", command: "Start-Sleep 60", timeout: 5 }, undefined);

  const started = Date.now();
  const waited = await job.execute("call", { id: 1, wait: 1 }, undefined);
  expect(Date.now() - started).toBeGreaterThanOrEqual(900);
  expect(waited.details).toEqual({ job: 1, running: true, quietPoll: true });

  const stopped = await job.execute("call", { id: 1, stop: true }, undefined);
  expect(text(stopped)).toMatch(/: stopped after \d+ s\./);
  expect(stopped.details).toEqual({ job: 1, running: false, stopped: true });
}, 30_000);

test("completed job history is compact: only the recent activity window remains addressable", async () => {
  const jobs = new Jobs();
  for (let index = 0; index < 20; index++) {
    jobs.adopt({ command: `job-${index}`, startedAt: Date.now(), exited: Promise.resolve(index), kill() {} });
    await Bun.sleep(0);
  }
  const retained = (jobs as unknown as { jobs: Map<number, unknown> }).jobs;
  expect(retained.size).toBe(8);
  expect([...retained.keys()].at(0)).toBe(13);
});

test("a poll with literal no-new-output text still reports new output", async () => {
  const jobs = new Jobs();
  const adopted = jobs.adopt({ command: "a long command", startedAt: Date.now(), exited: new Promise(() => {}), kill() {} })!;
  const job = jobTool(jobs);
  adopted.heard("(no new output)");
  const printed = await job.execute("printed", { id: adopted.id }, undefined);
  expect(text(printed)).toEndWith("\n\n(no new output)");
  expect(printed.details).not.toHaveProperty("quietPoll");
  const empty = await job.execute("empty", { id: adopted.id }, undefined);
  expect(empty.details).toMatchObject({ quietPoll: true });
});

test("a job there is none of is an error that lists the jobs there are", async () => {
  const jobs = new Jobs();
  const job = jobTool(jobs);
  const none = await job.execute("call", { id: 7 }, undefined).catch((error) => error);
  expect(none.message).toBe("There is no job 7. There are no jobs.");

  const run = shellTool({ cwd: process.cwd() }, shell, {}, jobs);
  await run.execute("call", { summary: "", command: "Start-Sleep 60", timeout: 1 }, undefined);
  const other = await job.execute("call", { id: 7 }, undefined).catch((error) => error);
  expect(other.message).toMatch(/^There is no job 7\. Jobs: 1 \(still running after \d+ s\)\.$/);
  jobs.stopAll();
}, 30_000);

test("a fifth timeout stops the command and says why; ending the session kills every job's process tree", async () => {
  const jobs = new Jobs();
  const run = shellTool({ cwd: process.cwd() }, shell, {}, jobs);
  // Each prints its own process id, so the test can see it stopped.
  const command = "$PID; Start-Sleep 120";
  const pids: number[] = [];
  for (let n = 1; n <= MAX_JOBS; n++) {
    const result = await run.execute("call", { summary: "", command, timeout: 20 }, undefined);
    expect(text(result)).toContain(`runs on as job ${n}.`);
    pids.push(Number(text(result).match(/\n(\d+)\n/)![1]));
  }
  expect(pids.every(alive)).toBe(true);

  const fifth = await run.execute("call", { summary: "", command, timeout: 20 }, undefined).catch((error) => error);
  expect(fifth).toBeInstanceOf(Error);
  expect(fifth.message).toContain("Shell exited; descendant status unknown.");
  expect(fifth.message).toContain(`It could not run on as a job: ${MAX_JOBS} jobs are already running. Stop one, or wait for one to end.`);
  const fifthPid = Number(fifth.message.replaceAll("\r", "").match(/\n(\d+)\n?/)![1]);
  await eventually("the fifth job's process to exit", () => !alive(fifthPid), { timeout: 5000, interval: 100 });
  // The four jobs were left alone.
  expect(pids.every(alive)).toBe(true);

  jobs.stopAll();
  await eventually("every job's process to exit", () => !pids.some(alive), { timeout: 10_000, interval: 100, state: () => pids.filter(alive) });
}, 150_000);

test("without jobs, as in a session from before them, a timed-out command is stopped as it always was", async () => {
  const run = shellTool({ cwd: process.cwd() }, shell);
  const failure = await run.execute("call", { summary: "", command: "Start-Sleep 60", timeout: 1 }, undefined).catch((error) => error);
  expect(failure.message).toContain("Shell exited; descendant status unknown. If it needs longer");
  expect(failure.message).not.toContain("job");
}, 30_000);

const KEY = "sk-ant-test-0000-not-a-real-key";

function toolResults(request: { json: any }): string[] {
  const found: string[] = [];
  for (const message of request.json.messages) {
    for (const block of Array.isArray(message.content) ? message.content : []) {
      if (block.type === "tool_result") found.push((typeof block.content === "string" ? block.content : block.content.map((c: any) => c.text ?? "").join("")).replaceAll("\r", ""));
    }
  }
  return found;
}

test("a real session: the job tool is sent after the built-ins and needs no permission; the session's end stops a job still running", async () => {
  const fake = startFakeProvider();
  const box = sandbox();
  try {
    await box.run(["login", "anthropic"], KEY + "\n");
    fake.script(
      { chunks: [], toolUse: { name: "shell", input: { command: "$null = $PID; Start-Sleep 12; 'finished'", timeout: 10 } } },
      { chunks: [], toolUse: { name: "job", input: { id: 1, wait: 30 } } },
      { chunks: [], toolUse: { name: "shell", input: { command: "$PID; Start-Sleep 120", timeout: 10 } } },
      { chunks: ["One finished, one left running."] },
    );
    // Allow-edits lets nothing but edits through unasked: the two commands are answered "y", the job call is not asked about.
    const result = await box.run(["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5", "--permissions", "ask"], "run them\ny\ny\n", { QM_ANTHROPIC_BASE_URL: fake.url });
    expect(result.code).toBe(0);

    const names = fake.requests[0]!.json.tools.map((tool: any) => tool.name);
    expect(names.slice(names.indexOf("ls"), names.indexOf("ls") + 2)).toEqual(["ls", "job"]);

    const [first, waited, second] = toolResults(fake.requests[3]!);
    expect(first).toStartWith("The command is still running after 10 seconds, its timeout, and runs on as job 1.");
    expect(waited).toMatch(/^Job 1 \(.*\): exit code 0 after \d+ s\.\n\nfinished\n$/);
    expect(second).toContain("runs on as job 2.");

    const events = box.records()[0]! as any[];
    const decisions = events.filter((event) => event.type === "permission").map((event) => [event.name, event.decision, event.how]);
    expect(decisions).toEqual([
      ["shell", "allowed", "asked"],
      ["job", "allowed", "read_only"],
      ["shell", "allowed", "asked"],
    ]);
    const results = events.filter((event) => event.type === "tool_result").map((event) => event.message);
    expect(results[0].isError).toBe(false);
    expect(results[0].details.job).toBe(1);

    // The session has ended: the second command's processes are gone.
    const pid = Number(second!.match(/\n(\d+)\n/)![1]);
    await eventually("the job's process to exit", () => !alive(pid), { timeout: 10_000, interval: 100 });
  } finally {
    await fake.stop();
    box.cleanup();
  }
}, 90_000);

test("steering releases both waits and preserves the original process and its output", async () => {
  const jobs = new Jobs();
  const run = shellTool({ cwd: process.cwd() }, shell, {}, jobs);
  const job = jobTool(jobs);
  // A steer releases the waits open when it comes.
  const waits = () => (jobs as unknown as { wake: Set<unknown> }).wake.size;
  const shellResult = run.execute("call", { summary: "", command: "Start-Sleep 3; 'still here'", timeout: 30 }, undefined);
  await eventually("the shell to wait on its command", () => waits() > 0);
  jobs.steer(true);
  expect((await shellResult).details).toEqual({ job: 1 });
  jobs.steer(false);
  const waiting = job.execute("wait", { id: 1, wait: 30 }, undefined);
  await eventually("the job wait to start", () => waits() > 0);
  jobs.steer(true);
  expect((await waiting).details).toEqual({ job: 1, running: true, quietPoll: true });
  jobs.steer(false);
  expect(text(await job.execute("finish", { id: 1, wait: 30 }, undefined))).toContain("still here");
}, 10000);

test("a slow foreground command moves to a tracked job without a steer", async () => {
  const jobs = new Jobs();
  jobs.backgroundAfterMs = 100;
  const seen: boolean[] = [];
  jobs.onChange = statuses => seen.push(statuses[0]!.endedAt !== undefined);
  const run = shellTool({ cwd: process.cwd() }, shell, {}, jobs);
  const result = await run.execute("call", { summary: "", command: "Start-Sleep 1", timeout: 30 }, undefined);
  expect(result.details).toEqual({ job: 1 });
  await jobTool(jobs).execute("finish", { id: 1, wait: 30 }, undefined);
  expect(seen).toEqual([false, true]);
});

test("foreground stop is bounded and never promises an unobserved exit", async () => {
  for (const abort of [true, false]) {
    const controller = new AbortController();
    let stops = 0;
    const run = shellTool({ cwd: process.cwd() }, shell, {
      defaultTimeoutMs: 10, stopGraceMs: 5,
      spawn: () => ({ pid: 1, stdout: new Response("partial").body!, stderr: new Response("").body!, exited: new Promise<number>(() => {}) }),
      stop: () => { stops++; throw new Error("could not stop"); },
    });
    const result = run.execute("call", { summary: "", command: "fixture" }, controller.signal);
    if (abort) controller.abort();
    const failure = await result.catch(error => error);
    expect(stops).toBe(1);
    expect(failure.message).toContain("exit not confirmed");
    expect(failure.message).toContain("partial");
  }
});

test("lost foreground exit keeps partial output", async () => {
  const run = shellTool({ cwd: process.cwd() }, shell, {
    spawn: () => ({ pid: 1, stdout: new Response("partial").body!, stderr: new Response("").body!, exited: Promise.reject(new Error("lost exit")) }),
  });
  const failure = await run.execute("call", { summary: "", command: "fixture" }, undefined).catch(error => error);
  expect(failure.message).toContain("partial");
  expect(failure.message).toContain("lost exit");
});

test("unconfirmed stop and failed exit observation never claim a stopped job", async () => {
  const jobs = new Jobs();
  const fixture = { command: "fixture", startedAt: Date.now(), kill() { throw new Error("denied"); } };
  jobs.adopt({ ...fixture, exited: new Promise<number>(() => {}) });
  jobs.adopt({ ...fixture, exited: Promise.reject(new Error("missing")) });
  let cleaned = false;
  jobs.adopt({ ...fixture, exited: new Promise<number>(() => {}), kill() { cleaned = true; } });
  const tool = jobTool(jobs, { stopGraceMs: 1 });
  const stop = await tool.execute("stop", { id: 1, stop: true }, undefined);
  expect(stop.details).toEqual({ job: 1, running: true, stopRequested: true });
  expect(text(stop)).toContain("exit not confirmed");
  expect(jobs.snapshot()[0]?.stopped).toBe(false);
  const lost = await tool.execute("lost", { id: 2 }, undefined);
  expect(text(lost)).toContain("exit status unavailable");
  expect(text(lost)).not.toContain("undefined");
  jobs.stopAll();
  expect(cleaned).toBe(true);
});

test("already cancelled and interrupted waits leave output for the next poll", async () => {
  for (const before of [true, false]) {
    const jobs = new Jobs();
    const job = jobs.adopt({ command: "fixture", startedAt: Date.now(), exited: new Promise<number>(() => {}), kill() {} })!;
    const tool = jobTool(jobs);
    job.heard("keep this");
    const controller = new AbortController();
    if (before) controller.abort();
    const wait = tool.execute("poll", { id: 1, wait: 60 }, controller.signal);
    controller.abort();
    await wait.catch(() => {});
    expect(text(await tool.execute("poll", { id: 1 }, undefined))).toContain("keep this");
  }
}, 2000);

test("a goal stop cannot confirm a lost exit on retry", async () => {
  const jobs = new Jobs();
  jobs.beginGoal("review");
  jobs.adopt({ command: "review", startedAt: Date.now(), exited: Promise.reject(new Error("lost exit")), kill() {} });
  expect(await jobs.stopGoal("review")).toBe(false);
  expect(await jobs.stopGoal("review")).toBe(false);
});

for (const failure of ["unconfirmed", "denied"]) {
  test(`goal stop retries a ${failure} kill and waits for confirmation`, async () => {
    const jobs = new Jobs();
    const finish = jobs.beginGoal("review");
    const exit = Promise.withResolvers<number>();
    let tries = 0;
    jobs.adopt({ command: "review", startedAt: Date.now(), exited: exit.promise, kill() {
      if (++tries === 1) {
        if (failure === "denied") throw new Error("denied");
        return;
      }
      exit.resolve(1);
    } });
    finish();
    expect(await jobs.stopGoal("review", 5)).toBe(false);
    expect(await jobs.stopGoal("review")).toBe(true);
    expect(jobs.snapshot()[0]?.stopped).toBe(true);
  });
}

test("an interrupted foreground command blocks removal until its exit is observed", async () => {
  const jobs = new Jobs();
  const finish = jobs.beginGoal("review");
  const exit = Promise.withResolvers<number>();
  const controller = new AbortController();
  const run = shellTool({ cwd: process.cwd() }, shell, {
    stopGraceMs: 5,
    spawn: () => ({ pid: 1, stdout: new Response("").body!, stderr: new Response("").body!, exited: exit.promise }),
    stop: () => false,
  }, jobs);
  const result = run.execute("call", { summary: "", command: "fixture" }, controller.signal);
  controller.abort();
  await expect(result).rejects.toThrow("exit not confirmed");
  finish();
  expect(await jobs.stopGoal("review")).toBe(false);
  exit.resolve(1);
  await exit.promise;
  expect(await jobs.stopGoal("review")).toBe(true);
});

test("a delivered follow-up does not inherit its goal's command ownership", async () => {
  const jobs = new Jobs();
  const finish = jobs.beginGoal("review");
  const goal = Promise.withResolvers<number>();
  const side = Promise.withResolvers<number>();
  jobs.watchForeground(goal.promise);
  jobs.developerMessage();
  jobs.adopt({ command: "review", startedAt: Date.now(), exited: goal.promise, kill: () => goal.resolve(1) });
  jobs.adopt({ command: "chat", startedAt: Date.now(), exited: side.promise, kill: () => side.resolve(1) });
  finish();
  expect(await jobs.stopGoal("review")).toBe(true);
  expect(jobs.snapshot().map(job => job.exitCode)).toEqual([1, undefined]);
  side.resolve(0);
});

test("individual stop checks job identity and never stops a sibling", async () => {
  const jobs = new Jobs();
  const killed:number[]=[];
  const make=(n:number)=>jobs.adopt({command:"test",startedAt:n,exited:new Promise<number>(()=>{}),kill(){killed.push(n)}})!;
  const first=make(20), second=make(30);
  expect(await jobs.stopOne(first.id,30)).toBe("inactive");
  expect(await jobs.stopOne(second.id,30)).toBe("requested");
  expect(await jobs.stopOne(second.id,30)).toBe("already");
  expect(killed).toEqual([30]);
});
