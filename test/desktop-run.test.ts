import { test, expect } from "bun:test";
import { desktopRunFixture, met } from "./desktop-run-fixture.ts";
import { eventually, serve } from "./harness.ts";
import { capReport, REPORT_CHARS } from "../src/plan-run.ts";
import { answerableDecisionKey, recoverRun, sameFailure } from "../src/studio.ts";

const t = desktopRunFixture();
const { post, run, control, goal, wait } = t;

const task = (id: string, status: string, ...others: { content: string; status: string }[]) => ({
  chunks: [], toolUse: { id, name: "tasks", input: { items: [{ content: "Finish the result", status }, ...others] } },
});

test("external handoff tasks stay pending without blocking the current goal", async () => {
  const approval = { content: "[external] Owner approval", status: "pending" };
  const update = task("list", "pending", approval);
  const finish = task("finish", "done", approval);
  t.fake.script(update, { chunks: ["Done"] }, finish, { chunks: ["Verified"] }, met);
  expect((await run(goal())).status).toBe(202);
  expect(await wait("complete")).toMatchObject({ attempt: 2, openTasks: 0 });
  expect(JSON.stringify(t.fake.requests[0]!.json.messages)).toContain("[external]");
  expect(JSON.stringify(t.fake.requests[2]!.json.messages)).toContain("1 unfinished task(s)");
  expect(JSON.stringify(t.fake.requests[3]!.json.messages)).toContain("[external] Owner approval");
});

test("goal resumes work instead of auditing a claim while tasks remain", async () => {
  t.fake.script(task("open", "pending"), { chunks: ["Done"] }, task("closed", "done"), { chunks: ["Now done"] }, met);
  expect((await run(goal())).status).toBe(202);
  expect(await wait("complete")).toMatchObject({ attempt: 2, openTasks: 0 });
  expect(JSON.stringify(t.fake.requests[2]!.json.messages)).toContain("unfinished task");
});

test("a failed task update cannot authorize completion", async () => {
  t.fake.script(task("open", "in_progress"), task("invalid", "bogus"), { chunks: ["Done"] }, { chunks: ["BLOCKED: Missing data"] });
  expect((await run(goal())).status).toBe(202);
  const result = await wait("blocked");
  expect(result.openTasks).toBe(1);
  expect(JSON.stringify(t.fake.requests[3]!.json.messages)).toContain("unfinished task");
  expect(t.fake.requests.length).toBe(4);
});

test("a goal recovers successful open task updates after the last run snapshot, not before the goal", () => {
  const time = new Date().toISOString();
  const snapshot = { seq: 2, type: "desktop_run", time, progress: { id: "goal", plan: goal(), status: "running", used: 0, elapsed: 0 } };
  const taskResult = { seq: 1, time, type: "tool_result", message: { toolName: "tasks", isError: false, details: { items: [{status: "pending"}] } } };
  expect(recoverRun([taskResult, snapshot])?.openTasks).toBeUndefined();
  const audit = { ...snapshot, progress: { ...snapshot.progress, review: true, tokensUsed: 91 } };
  const side = { time, type: "user_message", seq: 3, delivery: "steer" };
  expect(recoverRun([audit, side, { ...side, seq: 4, delivery: "followUp" }, { ...taskResult, seq: 5 }]))
    .toMatchObject({ review: false, openTasks: 1, tokensUsed: 91, plan: audit.progress.plan });
  expect(recoverRun([audit, { ...side, by: "extension" }])?.review).toBe(true);
  expect(recoverRun([snapshot, { ...taskResult, seq: 3 }])?.openTasks).toBe(1);
  const external = (status: string) => ({ ...taskResult, seq: 3, message: { ...taskResult.message,
    details: { items: [{ content: "[external] Owner approval", status }] } } });
  expect(recoverRun([snapshot, external("pending")])?.openTasks).toBe(0);
  expect(recoverRun([snapshot, external("in_progress")])?.openTasks).toBe(1);
});

test("a met audit cannot overrule an unresolved task", async () => {
  t.fake.script({ chunks: ["Done"] }, task("new", "pending"), met, { chunks: ["BLOCKED: Missing data"] });
  expect((await run(goal())).status).toBe(202);
  expect((await wait("blocked")).openTasks).toBe(1);
  expect(JSON.stringify(t.fake.requests.at(-1)!.json.messages)).toContain("unfinished task");
});

test("an extra task during audit keeps the goal and asks for fresh evidence", async () => {
  t.fake.script({ chunks: ["Initial work"] }, { chunks: ["Reviewing", "..."], holdLast: true }, { chunks: ["Handled the new request."] }, met);
  expect((await run(goal())).status).toBe(202);
  for (let n = 0; n < 200 && t.fake.requests.length < 2; n++) await Bun.sleep(10);
  expect(t.fake.requests).toHaveLength(2);
  const original = (await t.app.json(t.base + "/run")).desktopRun;
  expect((await post(t.base + "/queue", {kind:"steer", immediate:true, text:"Also inspect the log in parallel"})).status).toBe(201);
  const result = await wait("complete");
  expect(result).toMatchObject({id:original.id, plan:original.plan, attempt:1, used:4});
  expect(JSON.stringify(t.fake.requests[3]!.json.messages)).toContain("Also inspect the log in parallel");
  expect(t.box.records()[0]!.filter(e => e.type === "user_message" && e.delivery === "steer")).toHaveLength(1);
  const {requests} = await t.app.json(t.base + "/requests");
  expect(requests[1].interruption).toBe("steered");
}, 15000);

test("a side task during goal work is delivered once, without replacing the objective", async () => {
  t.fake.script({ chunks: ["Initial", "work"], holdLast: true }, { chunks: ["Reviewed both."] }, met);
  expect((await run(goal())).status).toBe(202);
  for (let n = 0; n < 200 && !t.fake.requests.length; n++) await Bun.sleep(10);
  const original = (await t.app.json(t.base + "/run")).desktopRun;
  expect((await post(t.base + "/queue", {kind:"steer", immediate:true, text:"Check the logs too"})).status).toBe(201);
  const result = await wait("complete");
  expect(result).toMatchObject({ id: original.id, plan: original.plan, used: 3, attempt: 1 });
  expect(JSON.stringify(t.fake.requests[2]!.json.messages)).toContain(original.plan.request);
  expect(t.box.records()[0]!.filter(e => e.type === "user_message" && e.delivery === "steer")).toHaveLength(1);
}, 15000);

test("steering during review still respects the token budget", async () => {
  t.fake.script({ chunks: ["Initial work"] }, { chunks: ["Reviewing", "..."], holdLast: true }, { chunks: ["Side task finished."], usage: { input: 100000, output: 2 } }, met);
  expect((await run({ ...goal(), tokenLimit: 100000 })).status).toBe(202);
  for (let n = 0; n < 200 && t.fake.requests.length < 2; n++) await Bun.sleep(10);
  expect((await post(t.base + "/queue", {kind:"steer", immediate:true, text:"Check logs"})).status).toBe(201);
  expect((await wait("blocked")).limitReached).toBe(true);
  expect(t.fake.requests).toHaveLength(3);
}, 15000);

// Each real PowerShell check can take seconds on Windows. Bound each step, not the sum.
async function waitThroughRequests(count: number) {
  for (let n = t.fake.requests.length + 1; n <= count; n++) {
    await eventually(`provider request ${n}`, () => t.fake.requests.length >= n, {
      state: () => ({ requests: t.fake.requests.length, checks: t.box.records().flat()
        .filter(e => e.type === "check_run").map(e => e.durationMs) }),
    });
  }
}

for (const fails of [false, true]) {
  test(`a read-only shell audit refreshes stale checks and retries only on failure (${fails ? "failure" : "pass"})`, async () => {
    // Use a flag outside the project so the shell checkpoint sees no file changes.
    const command = fails ? "if (Test-Path ../fail) { exit 1 }" : "exit 0";
    await Bun.write(t.box.work + "/.quartermaster/config.json", JSON.stringify({ checks: [
      { name: "fixture", command, autoIgnore: ["README.md"] },
    ] }));
    const live = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: t.box.work, permissionLevel: "yolo" });
    expect(live.status).toBe(201);
    t.base = "/api/sessions/" + ((await live.json()) as any).id;
    const inspect = fails ? "Set-Content ../fail yes" : "Get-Location";
    t.fake.script({ chunks: ["Done."] }, { chunks: [], toolUse: { id: "inspect", name: "shell", input: { command: inspect } } }, met, { chunks: ["BLOCKED: fixture failed"] });
    expect((await run(goal())).status).toBe(202);
    await waitThroughRequests(fails ? 4 : 3);
    const r = await wait(fails ? "blocked" : "complete");
    if (fails) {
      expect(r.note).toContain("fixture failed");
      expect(r.evidence).toBeUndefined(); // A new attempt cannot reuse the failed audit.
    } else expect(r.evidence).toEqual(["Replayed the check"]);
    expect(r.attempt).toBe(fails ? 2 : 1);
    expect(t.fake.requests).toHaveLength(fails ? 4 : 3);
  }, 50_000);
}

test("answering a blocked question continues the same round within the original limits", async () => {
  t.fake.script({ chunks: ["BLOCKED: Which phases should I implement?"] }, { chunks: ["Done."] }, met);
  await run({ ...goal(), tokenLimit: 60 });
  const r = await wait("blocked");
  const answer = { text: "All three phases", answerGoal: answerableDecisionKey(r) };
  expect((await post(t.base + "/messages", answer)).status).toBe(202);
  const result = await wait("complete");
  expect(result).toMatchObject({ id: r.id, plan: r.plan, attempt: 1, used: 3 });
  expect(t.fake.requests).toHaveLength(3);
  expect(JSON.stringify(t.fake.requests[1]!.json.messages).split(answer.text)).toHaveLength(2);
  expect((await post(t.base + "/messages", answer)).ok).toBe(false);
}, 15000);

test("a saved 3/3 goal can retry without changing its request and time limits", async () => {
  t.fake.script({ chunks: ["BLOCKED: waiting"] }, { chunks: ["Repaired"] }, met);
  await run(goal());
  const r = await wait("blocked");
  expect((await post(t.base + "/end", {})).ok).toBe(true);
  const events = t.box.records()[0]!;
  const snapshot = events.findLast(event => event.type === "desktop_run")!;
  snapshot.progress = { ...r, plan: { ...r.plan, rounds: 3, requests: 300, minutes: 120 }, used: 157,
    attempt: 3, blockReason: "rounds", note: "Round limit reached. Review the evidence." };
  await Bun.write(t.box.recordFiles()[0]!, events.map(event => JSON.stringify(event) + "\n").join(""));
  expect((await post(t.base + "/continue", {})).ok).toBe(true);
  expect((await control(r.id, "resume")).ok).toBe(true);
  expect(await wait("complete")).toMatchObject({ id: r.id, attempt: 4, used: 159, plan: { requests: 300, minutes: 120 } });
});

test("a goal can retry beyond three rounds but cannot exceed its token budget", async () => {
  // Different reasons each round: progress, so only the budget stops it.
  const retry = (reason: string) => ({ chunks: [JSON.stringify({ verdict: "retry", reason })] });
  const work = { chunks: ["Work"] };
  t.fake.script(work, retry("missing the parser"), work, retry("missing the tests"), work, retry("missing the docs"), work, met);
  await run({ ...goal(), tokenLimit: 105 });
  const r = await wait("blocked");
  expect(r).toMatchObject({ used: 7, tokensUsed: 105, attempt: 4, limitReached: true });
  expect((await control(r.id, "resume")).ok).toBe(false);
  expect(t.fake.requests).toHaveLength(7);
}, 15000);

test("a delayed answer cannot resolve the next decision of the same goal", async () => {
  t.fake.script({ chunks: ["BLOCKED: Please choose a folder."] }, { chunks: ["BLOCKED: DECISION: Branch name needed."] },
    { chunks: ["Done."] }, met);
  await run(goal());
  const r = await wait("blocked");
  const answer = { text: "Folder A", answerGoal: answerableDecisionKey(r) };
  expect(answer.answerGoal).toBeDefined();
  expect((await post(t.base + "/messages", answer)).ok).toBe(true);
  const next = await wait("blocked");
  expect(next.id).toBe(r.id);
  expect(answerableDecisionKey(next)).not.toBe(answer.answerGoal);
  expect((await post(t.base + "/messages", answer)).ok).toBe(false);
  expect((await post(t.base + "/messages", { ...answer, answerGoal: r.id })).ok).toBe(false);
  expect(await wait("blocked")).toEqual(next);
  expect(t.fake.requests).toHaveLength(2);
  expect((await post(t.base + "/messages", { text: "main", answerGoal: answerableDecisionKey(next) })).ok).toBe(true);
  expect(await wait("complete")).toMatchObject({ id: r.id, attempt: 1, used: 4 });
}, 15000);

test("checks repeat only on an exact match; audit reasons repeat after normalising", () => {
  const was = (kind: "checks" | "retry", detail: string) => ({ kind, detail, count: 1 });
  expect(sameFailure(undefined, { kind: "checks", detail: "fixture failed" })).toBe(false);
  expect(sameFailure(was("checks", "fixture failed"), { kind: "checks", detail: "fixture failed" })).toBe(true);
  expect(sameFailure(was("checks", "fixture failed"), { kind: "checks", detail: "Fixture failed" })).toBe(false);
  expect(sameFailure(was("retry", "Missing the 2 tests."), { kind: "retry", detail: "missing  the 3 tests" })).toBe(true);
  expect(sameFailure(was("retry", "missing the tests"), { kind: "retry", detail: "missing the docs" })).toBe(false);
  expect(sameFailure(was("retry", "fixture failed"), { kind: "checks", detail: "fixture failed" })).toBe(false);
});

test("a goal whose checks fail the same way three rounds in a row stops and tells each round why", async () => {
  await Bun.write(t.box.work + "/.quartermaster/config.json", JSON.stringify({ checks: [{ name: "fixture", command: "exit 1" }] }));
  const live = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: t.box.work, permissionLevel: "yolo" });
  t.base = "/api/sessions/" + ((await live.json()) as any).id;
  t.fake.script({ chunks: ["Done."] }, { chunks: ["Done again."] }, { chunks: ["Still done."] }, { chunks: ["Never sent."] });
  expect((await run(goal())).status).toBe(202);
  await waitThroughRequests(3);
  const r = await wait("blocked");
  expect(r.note).toContain("repeated for 3 rounds");
  expect(r).toMatchObject({ attempt: 3, failure: { kind: "checks", count: 3 } });
  expect(t.fake.requests).toHaveLength(3);
  expect(JSON.stringify(t.fake.requests[1]!.json.messages)).toContain("did not pass the project checks");
  // Retry counts again from one instead of stopping straight away.
  t.fake.script({ chunks: ["Fourth try."] }, { chunks: ["Fifth."] }, { chunks: ["Sixth."] });
  expect((await control(r.id, "resume")).ok).toBe(true);
  await waitThroughRequests(6);
  expect(await wait("blocked")).toMatchObject({ attempt: 6, failure: { count: 3 } });
}, 80_000);

test("a goal with no activity is interrupted, but not while a prompt waits for the developer", async () => {
  await t.app.stop();
  t.app = await serve(t.box, { QM_ANTHROPIC_BASE_URL: t.fake.url, QM_RETRY_BASE_MS: "0", QM_GOAL_IDLE_MS: "500" });
  const open = async (permissionLevel: string) => {
    const live = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: t.box.work, permissionLevel });
    t.base = "/api/sessions/" + ((await live.json()) as any).id;
  };
  await open("ask");
  t.fake.script({ chunks: [], toolUse: { id: "ask", name: "write", input: { path: "a.txt", content: "a\n" } } });
  const asked = ((await (await run(goal())).json()) as any).progress.id;
  const waiting = async () => (await t.app.json("/api/sessions")).sessions.find((s: any) => t.base.endsWith(s.id))?.live?.waitingFor;
  expect(await eventually("the session to wait for a permission", waiting, { timeout: 2_000, interval: 10 })).toEqual({ kind: "permission" });
  await Bun.sleep(1500);
  expect((await t.app.json(t.base + "/run")).desktopRun.status).toBe("running");
  expect((await control(asked, "stop")).ok).toBe(true);
  await wait("stopped");

  await open("yolo");
  t.fake.script({ chunks: ["Working", " on it"], holdLast: true });
  expect((await run(goal())).status).toBe(202);
  const stuck = await wait("blocked");
  expect(stuck).toMatchObject({ blockReason: "interrupted", continueAttempt: true });
  expect(stuck.note).toContain("No activity for 1 s");
  t.fake.release();
  t.fake.script({ chunks: ["Done."] }, met);
  expect((await control(stuck.id, "resume")).ok).toBe(true);
  expect((await wait("complete")).id).toBe(stuck.id);
}, 20000);

test("goal workers charge cached and uncached tokens before the chief can start", async () => {
  const plan = goal();
  plan.steps[0]!.jobs = [{ brief: "Inspect the fixture", access: "read" }];
  t.fake.script({ chunks: ["Worker result"], usage: { input: 21, output: 5, cacheRead: 8, cacheWrite: 6 } });
  expect((await run({ ...plan, tokenLimit: 39 })).status).toBe(202);
  const blocked = await wait("blocked");
  expect(blocked).toMatchObject({ tokensUsed: 40, limitReached: true });
  expect(t.fake.requests).toHaveLength(1);
  t.fake.script({ chunks: ["Finished."] }, met);
  expect((await post(t.base + "/run", { action: "resume", id: blocked.id, limits: { tokenLimit: 70 } })).ok).toBe(true);
  expect(await wait("complete")).toMatchObject({ tokensUsed: 70, used: 3 });
}, 15000);

test("a recovered goal keeps the last charged total without double counting", () => {
  const progress = { id: "g", plan: goal(), status: "running", tokensUsed: 20, used: 1, elapsed: 0 };
  const events = [{ type: "desktop_run", time: "", seq: 0, progress },
    { type: "desktop_tokens", time: "", seq: 1, id: "g", tokensUsed: 35 },
    { type: "desktop_tokens", time: "", seq: 2, id: "other", tokensUsed: 80 }];
  expect(recoverRun(events)?.tokensUsed).toBe(35);
});

test("a paused goal recovers the requests and time its Handoff turn recorded alone", () => {
  const progress = { id: "g", plan: goal(), status: "paused", tokensUsed: 20, used: 3, elapsed: 1000 };
  const events = [{ type: "desktop_run", time: "", seq: 0, progress },
    { type: "desktop_request", time: "", seq: 1, id: "g", used: 4, elapsed: 1500 },
    { type: "desktop_request", time: "", seq: 2, id: "g", used: 5, elapsed: 2500 },
    { type: "desktop_request", time: "", seq: 3, id: "other", used: 9, elapsed: 9000 }];
  expect(recoverRun(events)).toMatchObject({ status: "paused", used: 5, elapsed: 2500, tokensUsed: 20 });
});

test("a workers' report is kept to its cap with every job's heading and start", () => {
  const job = (n: number, size: number) => `## Job ${n} of 3 (read)\nReport ${n} ${"z".repeat(size)}\n`;
  const report = job(1, 100_000) + job(2, 10) + job(3, 100_000);
  const kept = capReport(report)!;
  expect(kept.length).toBeLessThanOrEqual(REPORT_CHARS);
  for (const n of [1, 2, 3]) expect(kept).toContain(`## Job ${n} of 3 (read)\nReport ${n} `);
  expect(capReport("short")).toBe("short");
});
