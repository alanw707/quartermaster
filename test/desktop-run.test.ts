import { test, expect, beforeEach, afterEach } from "bun:test";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { eventually, sandbox, serve, type Sandbox, type Served } from "./harness.ts";
import { capReport, REPORT_CHARS } from "../src/plan-run.ts";
import { answerableDecisionKey, blankPlan, recoverRun, sameFailure, templates, type Plan, type Progress } from "../src/studio.ts";

let fake: FakeProvider, box: Sandbox, app: Served, base: string;
const post = (path: string, data: unknown) =>
  app.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
const run = (plan: Plan) => post(base + "/run", { action: "start", plan });
const control = (id: string, action: string) => post(base + "/run", { action, id });
const goal = () => ({ ...blankPlan("goal"), request: "Complete the fixture", criteria: "A correct result" });
async function wait(status: string) {
  let r: Progress | undefined;
  for (let n = 0; n < 250; n++) {
    const live = await app.json(base + "/run");
    r = live?.desktopRun;
    if (r?.status === status && (!live.busy || status === "running")) return r!;
    await Bun.sleep(20);
  }
  throw Error("Waiting for " + status + " got " + r?.status + " " + r?.note);
}
beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  await box.run(["login", "anthropic"], "sk-ant-local-test-key\n");
  app = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url, QM_RETRY_BASE_MS: "0" });
  const r = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask" });
  expect(r.status).toBe(201);
  base = "/api/sessions/" + ((await r.json()) as any).id;
});
afterEach(async () => {
  fake.release();
  await app.stop();
  await fake.stop();
  box.cleanup();
});
const met = { chunks: [JSON.stringify({ verdict: "met", evidence: ["Replayed the check"] })] };
test("a goal evaluates its outcome, repairs and audits again", async () => {
  fake.script(
    { chunks: ["Attempt 1"] },
    { chunks: ['{"verdict":"retry","reason":"missing result"}'] },
    { chunks: ["Attempt 2"] },
    met,
  );
  expect((await run(goal())).status).toBe(202);
  const r = await wait("complete");
  expect(r.evidence).toEqual(["Replayed the check"]);
  expect(r.attempt).toBe(2);
  expect(r.used).toBe(4);
  expect(fake.requests.length).toBe(4);
});
test("a goal respects the token budget even inside tool use", async () => {
  fake.script({ chunks: [], toolUse: { name: "read", id: "r", input: { path: "missing" } } });
  expect((await run({ ...goal(), tokenLimit: 15 })).status).toBe(202);
  const r = await wait("blocked");
  expect(fake.requests).toHaveLength(1);
  expect((await control(r.id, "resume")).ok).toBe(false);
  expect((await post(base + "/run", { action: "resume", id: r.id, limits: { tokenLimit: 15 } })).ok).toBe(false);
  expect((await post(base + "/run", { action: "resume", id: r.id, limits: { tokenLimit: 10 } })).ok).toBe(false);
  expect(await wait("blocked")).toMatchObject({ tokensUsed: 15, plan: { tokenLimit: 15 } });
  fake.script({ chunks: ["Complete the interrupted round"] }, met);
  expect((await post(base + "/run", { action: "resume", id: r.id, limits: { tokenLimit: 60 } })).status).toBe(202);
  const finished = await wait("complete");
  expect(finished).toMatchObject({ id: r.id, attempt: r.attempt, used: 3, tokensUsed: 45, plan: { tokenLimit: 60 } });
  expect(finished.elapsed).toBeGreaterThanOrEqual(r.elapsed);
});
test("pause and resume preserve the goal and reject duplicate starts and stale controls", async () => {
  fake.script({ chunks: ["Start", " hold"], holdLast: true }, { chunks: ["Resume"] }, met);
  expect((await run(goal())).ok).toBe(true);
  const r = await wait("running");
  while (!fake.requests.length) await Bun.sleep(10);
  expect((await run(goal())).ok).toBe(false);
  expect((await control("old", "stop")).ok).toBe(false);
  expect((await control(r.id, "pause")).ok).toBe(true);
  await wait("paused");
  fake.release();
  expect((await control(r.id, "resume")).ok).toBe(true);
  expect((await wait("complete")).id).toBe(r.id);
});
test("interrupting a side turn cancels queued Resume without changing the goal limits", async () => {
  fake.script({ chunks: ["Start", " hold"], holdLast: true }, { chunks: ["Side turn", " hold"], holdLast: true });
  expect((await run(goal())).ok).toBe(true);
  const r = await wait("running");
  while (!fake.requests.length) await Bun.sleep(10);
  expect((await control(r.id, "pause")).ok).toBe(true);
  const paused = await wait("paused");
  expect((await post(base + "/messages", { text: "Explain the result" })).ok).toBe(true);
  while (fake.requests.length < 2) await Bun.sleep(10);
  expect((await control("stale", "resume")).ok).toBe(false);
  expect((await post(base + "/run", { action: "resume", id: r.id, limits: { minutes: 0 } })).ok).toBe(false);
  expect((await control(r.id, "resume")).status).toBe(202);
  expect((await control(r.id, "resume")).status).toBe(202);
  expect((await app.json(base + "/run")).desktopRun.resumeQueued).toBe(true);
  expect((await post(base + "/interrupt", {})).ok).toBe(true);
  expect(await wait("paused")).toEqual(paused);
  expect(fake.requests).toHaveLength(2);
});
test("saved workflow honours a gate and advances only on approval", async () => {
  const plan = structuredClone(templates[1]!);
  plan.steps[0]!.gate = true;
  plan.steps[1]!.jobs = [{ brief: "Find regressions", access: "read" }];
  expect((await post("/api/templates", { plan })).ok).toBe(true);
  expect((await post("/api/templates", { plan })).ok).toBe(false);
  expect((await app.json("/api/templates")).saved[0]).toEqual(plan);
  const done = (id: string) => ({ chunks: [], toolUse: { name: "stage_done", id, input: { summary: "Done." } } });
  fake.script(done("d1"), { chunks: ["Done"] }, { chunks: ["Unique second stage report"] }, done("d2"), { chunks: ["Complete"] });
  expect((await run(plan)).status).toBe(202);
  await wait("approval");
  expect(fake.requests).toHaveLength(2);
  expect((await post(base + "/workflow/gate", { stage: plan.steps[0]!.name, decision: "approve" })).ok).toBe(true);
  await wait("complete");
  expect(fake.requests).toHaveLength(5);
  expect(JSON.stringify(fake.requests[3]!.json)).toContain("Unique second stage report");
});
test("direct read workers have reports in the combined review without a chief request", async () => {
  const plan = blankPlan("workers");
  plan.steps[0]!.jobs = [
    { brief: "Review A", access: "read" },
    { brief: "Review B", access: "read" },
  ];
  fake.script({ chunks: ["Report A"] }, { chunks: ["Report B"] });
  expect((await run(plan)).status).toBe(202);
  const r = await wait("complete");
  expect(r.report).toContain("Report A");
  const update = (await app.json(base)).exchange.find((item: any) => item.kind === "team_update");
  expect(update.reports.map((report: any) => report.brief)).toEqual(["Review A", "Review B"]);
  expect(JSON.stringify(update)).not.toContain("claude-sonnet");
  expect(fake.requests.length).toBe(2);
  expect((await app.json(base + "/combined/" + r.call)).workers).toHaveLength(2);
});

test("a reopened goal cannot treat a missing exit promise as a confirmed exit", async () => {
  fake.script({ chunks: ["BLOCKED: waiting for input"] });
  await run(goal());
  const r = await wait("blocked");
  expect((await post(base + "/end", {})).ok).toBe(true);
  // Recreate the persisted snapshot after an unsuccessful stop, without
  // leaving a real unkillable process behind in the test environment.
  const events = box.records()[0]!;
  const snapshot = events.findLast(event => event.type === "desktop_run")!;
  snapshot.progress = { ...r, blockReason: "unconfirmedExit", note: "Exit pending" };
  await Bun.write(box.recordFiles()[0]!, events.map(event => JSON.stringify(event) + "\n").join(""));
  expect((await post(base + "/continue", {})).ok).toBe(true);
  expect((await control(r.id, "stop")).ok).toBe(true);
  expect((await wait("blocked")).blockReason).toBe("unconfirmedExit");
  expect((await control(r.id, "resume")).ok).toBe(false);
});

test("a reopened goal retains its request count and waits for explicit resume", async () => {
  fake.script(
    { chunks: ["Needs help"] },
    { chunks: ['{"verdict":"blocked","reason":"missing input"}'] },
    { chunks: ["Repaired"] },
    met,
  );
  expect((await run({ ...goal(), tokenLimit: 60 })).ok).toBe(true);
  const r = await wait("blocked");
  expect(r.used).toBe(2);
  expect((await post(base + "/end", {})).ok).toBe(true);
  expect((await post(base + "/continue", {})).ok).toBe(true);
  expect((await wait("blocked")).id).toBe(r.id);
  expect(fake.requests).toHaveLength(2);
  expect((await control(r.id, "resume")).ok).toBe(true);
  expect(await wait("complete")).toMatchObject({ used: 4, tokensUsed: 60 });
});

test("a stage halts at the retry limit and can be stopped without another turn", async () => {
  const plan = structuredClone(templates[1]!);
  plan.steps[0]!.model = "anthropic/claude-haiku-4-5";
  fake.script({ chunks: ["No claim"] }, { chunks: ["Still no claim"] });
  expect((await run(plan)).ok).toBe(true);
  const r = await wait("blocked");
  expect(r.attempt).toBe(2);
  expect(fake.requests[0]!.json.model).toBe("claude-haiku-4-5");
  expect((await control(r.id, "stop")).ok).toBe(true);
  await wait("stopped");
  expect(fake.requests).toHaveLength(2);
});
test("write delegation keeps the patch outside the project until preview and accept", async () => {
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(["git", "-C", box.work, ...args]);
    if (result.exitCode !== 0) throw Error(result.stderr.toString());
  };
  git("init", "-q", "-b", "main");
  git("config", "core.autocrlf", "false");
  const file = box.work + "/a.txt";
  await Bun.write(file, "before\n");
  git("add", "a.txt");
  git("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-qm", "seed");
  const start = await post("/api/sessions", {
    provider: "anthropic",
    model: "claude-sonnet-4-5",
    cwd: box.work,
    permissionLevel: "yolo",
  });
  base = "/api/sessions/" + ((await start.json()) as any).id;
  const plan = blankPlan("workers");
  plan.steps[0]!.jobs = [{ brief: "Change a.txt", access: "write" }];
  fake.script(
    { chunks: [], toolUse: { id: "inspect", name: "read", input: { path: "a.txt" } } },
    { chunks: [], toolUse: { id: "patch", name: "write", input: { path: "a.txt", content: "after\n" } } },
    { chunks: ["Changed a.txt"] },
  );
  expect((await run(plan)).ok).toBe(true);
  const r = await wait("complete");
  const target = base + "/combined/" + r.call;
  const workerId = (await app.json(target)).workers[0].workerId;
  const preview = await post(target + "/accept/plan", { workerId });
  if (!preview.ok) throw Error((await preview.text()) + JSON.stringify(await app.json(target)) + r.report);
  expect(preview.status).toBe(200);
  expect(await Bun.file(file).text()).toBe("before\n");
  expect((await post(target + "/accept", { planToken: ((await preview.json()) as any).planToken })).ok).toBe(true);
  expect(await Bun.file(file).text()).toBe("after\n");
});
test("a built-in workflow can start from the composer and rejects another active plan", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "claim", name: "stage_done", input: { summary: "Scope defined" } } },
    { chunks: ["Ready for approval."] },
  );
  const started = await post(base + "/commands/workflow", { argument: "feature Build a local widget" });
  expect(started.status).toBe(202);
  const r = await wait("approval");
  expect(r.plan.request).toBe("Build a local widget");
  expect((await run(goal())).ok).toBe(false);
  expect((await post(base + "/workflow/gate", { stage: "Plan", decision: "reject" })).ok).toBe(true);
  await wait("paused");
  expect((await control(r.id, "stop")).ok).toBe(true);
  await wait("stopped");
  expect(fake.requests).toHaveLength(2);
});

test("two consecutive automatic Handoffs keep the same goal token budget", async () => {
  const full = { chunks: ["Work done."], usage: { input: 111_000, output: 100 } };
  fake.script(full, { chunks: ["First Handoff."] }, full, { chunks: ["Second Handoff."] }, { chunks: ["Ready."] });
  const started = await run({ ...goal(), tokenLimit: 222245 });
  const id = ((await started.json()) as any).progress.id;
  for (let hop = 0; hop < 2; hop++) {
    let next: string | undefined;
    for (let i = 0; i < 150 && !next; i++) {
      next = (await app.json(base + "/handoff")).handoff?.startedSessionId;
      if (!next) await Bun.sleep(20);
    }
    expect(next).toBeTruthy();
    base = "/api/sessions/" + next;
  }
  expect(await wait("paused")).toMatchObject({ id, used: 5, plan: { tokenLimit: 222245 } });
  expect((await control(id, "resume")).ok).toBe(false);
  expect(fake.requests).toHaveLength(5);
});

test("a Handoff can exhaust the remaining token budget before starting the next session", async () => {
  fake.script({ chunks: ["Work done."], usage: { input: 111_000, output: 100 } }, { chunks: ["Carry over."] });
  expect((await run({ ...goal(), tokenLimit: 111115 })).ok).toBe(true);
  for (let i = 0; i < 150; i++) {
    const result = await app.json(base + "/handoff");
    if (result.handoff) {
      expect(result.handoff.startedSessionId).toBeNull();
      expect(result.handoff.desktopRun).toMatchObject({ used: 2, status: "paused", plan: { tokenLimit: 111115 } });
      expect(fake.requests).toHaveLength(2);
      return;
    }
    await Bun.sleep(20);
  }
  throw Error("No automatic Handoff");
});

test("same-folder handoff carries the goal, without auto-resuming the loop", async () => {
  fake.script({ chunks: ["BLOCKED: Clarify the goal"] }, { chunks: ["Carry over the goal."] }, { chunks: ["Understood."] });
  expect((await run(goal())).ok).toBe(true);
  const old = await wait("blocked");
  expect((await post(base + "/handoff", {})).ok).toBe(true);
  for (let i = 0; i < 150; i++) {
    if ((await app.api(base + "/handoff")).ok && (await app.json(base + "/handoff")).handoff) break;
    await Bun.sleep(20);
  }
  const start = await post(base + "/handoff/start", {});
  expect(start.status).toBe(201);
  base = "/api/sessions/" + ((await start.json()) as any).id;
  const r = await wait("blocked");
  expect(r.id).toBe(old.id);
  expect(r.used).toBe(old.used);
  expect(fake.requests).toHaveLength(3);
});

test("a manual worker assignment can be steered from its chief before the worker finishes", async () => {
  const plan = blankPlan("workers");
  plan.steps[0]!.jobs = [{ brief: "Review A", access: "read" }];
  fake.script(
    { chunks: ["Checking ", "the data."], holdLast: true },
    { chunks: ["Changing focus."] },
    { chunks: ["The data is ready."] },
  );
  expect((await run(plan)).status).toBe(202);
  const until = async (count: number) => {
    for (let n = 0; n < 150 && fake.requests.length < count; n++) await Bun.sleep(20);
    expect(fake.requests.length).toBe(count);
  };
  await until(1);
  expect((await post(base + "/queue", { kind: "steer", text: "Focus on data quality", immediate: true })).status).toBe(201);
  await until(2);
  expect(JSON.stringify(fake.requests[1]!.json.messages)).toContain("Focus on data quality");
  fake.release();
  const result = await wait("complete");
  expect(result.report).toContain("Checking the data.");
  expect(JSON.stringify(fake.requests[2]!.json.messages)).toContain("Checking the data.");
  expect((await app.json(base + "/combined")).calls).toHaveLength(1);
}, 15000);

const task = (id: string, status: string, ...others: { content: string; status: string }[]) => ({
  chunks: [], toolUse: { id, name: "tasks", input: { items: [{ content: "Finish the result", status }, ...others] } },
});

test("external handoff tasks stay pending without blocking the current goal", async () => {
  const approval = { content: "[external] Owner approval", status: "pending" };
  const update = task("list", "pending", approval);
  const finish = task("finish", "done", approval);
  fake.script(update, { chunks: ["Done"] }, finish, { chunks: ["Verified"] }, met);
  expect((await run(goal())).status).toBe(202);
  expect(await wait("complete")).toMatchObject({ attempt: 2, openTasks: 0 });
  expect(JSON.stringify(fake.requests[0]!.json.messages)).toContain("[external]");
  expect(JSON.stringify(fake.requests[2]!.json.messages)).toContain("1 unfinished task(s)");
  expect(JSON.stringify(fake.requests[3]!.json.messages)).toContain("[external] Owner approval");
});

test("goal resumes work instead of auditing a claim while tasks remain", async () => {
  fake.script(task("open", "pending"), { chunks: ["Done"] }, task("closed", "done"), { chunks: ["Now done"] }, met);
  expect((await run(goal())).status).toBe(202);
  expect(await wait("complete")).toMatchObject({ attempt: 2, openTasks: 0 });
  expect(JSON.stringify(fake.requests[2]!.json.messages)).toContain("unfinished task");
});

test("a failed task update cannot authorize completion", async () => {
  fake.script(task("open", "in_progress"), task("invalid", "bogus"), { chunks: ["Done"] }, { chunks: ["BLOCKED: Missing data"] });
  expect((await run(goal())).status).toBe(202);
  const result = await wait("blocked");
  expect(result.openTasks).toBe(1);
  expect(JSON.stringify(fake.requests[3]!.json.messages)).toContain("unfinished task");
  expect(fake.requests.length).toBe(4);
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
  fake.script({ chunks: ["Done"] }, task("new", "pending"), met, { chunks: ["BLOCKED: Missing data"] });
  expect((await run(goal())).status).toBe(202);
  expect((await wait("blocked")).openTasks).toBe(1);
  expect(JSON.stringify(fake.requests.at(-1)!.json.messages)).toContain("unfinished task");
});

test("an extra task during audit keeps the goal and asks for fresh evidence", async () => {
  fake.script({ chunks: ["Initial work"] }, { chunks: ["Reviewing", "..."], holdLast: true }, { chunks: ["Handled the new request."] }, met);
  expect((await run(goal())).status).toBe(202);
  for (let n = 0; n < 200 && fake.requests.length < 2; n++) await Bun.sleep(10);
  expect(fake.requests).toHaveLength(2);
  const original = (await app.json(base + "/run")).desktopRun;
  expect((await post(base + "/queue", {kind:"steer", immediate:true, text:"Also inspect the log in parallel"})).status).toBe(201);
  const result = await wait("complete");
  expect(result).toMatchObject({id:original.id, plan:original.plan, attempt:1, used:4});
  expect(JSON.stringify(fake.requests[3]!.json.messages)).toContain("Also inspect the log in parallel");
  expect(box.records()[0]!.filter(e => e.type === "user_message" && e.delivery === "steer")).toHaveLength(1);
  const {requests} = await app.json(base + "/requests");
  expect(requests[1].interruption).toBe("steered");
}, 15000);

test("a side task during goal work is delivered once, without replacing the objective", async () => {
  fake.script({ chunks: ["Initial", "work"], holdLast: true }, { chunks: ["Reviewed both."] }, met);
  expect((await run(goal())).status).toBe(202);
  for (let n = 0; n < 200 && !fake.requests.length; n++) await Bun.sleep(10);
  const original = (await app.json(base + "/run")).desktopRun;
  expect((await post(base + "/queue", {kind:"steer", immediate:true, text:"Check the logs too"})).status).toBe(201);
  const result = await wait("complete");
  expect(result).toMatchObject({ id: original.id, plan: original.plan, used: 3, attempt: 1 });
  expect(JSON.stringify(fake.requests[2]!.json.messages)).toContain(original.plan.request);
  expect(box.records()[0]!.filter(e => e.type === "user_message" && e.delivery === "steer")).toHaveLength(1);
}, 15000);

test("steering during review still respects the token budget", async () => {
  fake.script({ chunks: ["Initial work"] }, { chunks: ["Reviewing", "..."], holdLast: true }, { chunks: ["Side task finished."], usage: { input: 100000, output: 2 } }, met);
  expect((await run({ ...goal(), tokenLimit: 100000 })).status).toBe(202);
  for (let n = 0; n < 200 && fake.requests.length < 2; n++) await Bun.sleep(10);
  expect((await post(base + "/queue", {kind:"steer", immediate:true, text:"Check logs"})).status).toBe(201);
  expect((await wait("blocked")).limitReached).toBe(true);
  expect(fake.requests).toHaveLength(3);
}, 15000);

for (const fails of [false, true]) {
  test(`a read-only shell audit refreshes stale checks and retries only on failure (${fails ? "failure" : "pass"})`, async () => {
    // Use a flag outside the project so the shell checkpoint sees no file changes.
    const command = fails ? "if (Test-Path ../fail) { exit 1 }" : "exit 0";
    await Bun.write(box.work + "/.quartermaster/config.json", JSON.stringify({ checks: [
      { name: "fixture", command, autoIgnore: ["README.md"] },
    ] }));
    const live = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "yolo" });
    expect(live.status).toBe(201);
    base = "/api/sessions/" + ((await live.json()) as any).id;
    const inspect = fails ? "Set-Content ../fail yes" : "Get-Location";
    fake.script({ chunks: ["Done."] }, { chunks: [], toolUse: { id: "inspect", name: "shell", input: { command: inspect } } }, met, { chunks: ["BLOCKED: fixture failed"] });
    expect((await run(goal())).status).toBe(202);
    const r = await wait(fails ? "blocked" : "complete");
    if (fails) {
      expect(r.note).toContain("fixture failed");
      expect(r.evidence).toBeUndefined(); // A new attempt cannot reuse the failed audit.
    } else expect(r.evidence).toEqual(["Replayed the check"]);
    expect(r.attempt).toBe(fails ? 2 : 1);
    expect(fake.requests).toHaveLength(fails ? 4 : 3);
  }, 15000);
}

test("answering a blocked question continues the same round within the original limits", async () => {
  fake.script({ chunks: ["BLOCKED: Which phases should I implement?"] }, { chunks: ["Done."] }, met);
  await run({ ...goal(), tokenLimit: 60 });
  const r = await wait("blocked");
  const answer = { text: "All three phases", answerGoal: answerableDecisionKey(r) };
  expect((await post(base + "/messages", answer)).status).toBe(202);
  const result = await wait("complete");
  expect(result).toMatchObject({ id: r.id, plan: r.plan, attempt: 1, used: 3 });
  expect(fake.requests).toHaveLength(3);
  expect(JSON.stringify(fake.requests[1]!.json.messages).split(answer.text)).toHaveLength(2);
  expect((await post(base + "/messages", answer)).ok).toBe(false);
}, 15000);

for (const action of ["cancelResume", "interrupt"]) {
  test(`a queued blocked-goal Retry is discarded on ${action}`, async () => {
    fake.script({ chunks: ["BLOCKED: Need input."] }, { chunks: ["Side", " reply"], holdLast: true });
    await run(goal());
    const blocked = await wait("blocked");
    await post(base + "/messages", { text: "Side question" });
    for (let n = 0; n < 100 && fake.requests.length < 2; n++) await Bun.sleep(20);
    expect((await control(blocked.id, "resume")).ok).toBe(true);
    expect((await app.json(base + "/run")).desktopRun.resumeQueued).toBe(true);
    if (action === "interrupt") expect((await post(base + "/interrupt", {})).ok).toBe(true);
    else expect((await control(blocked.id, action)).ok).toBe(true);
    fake.release();
    expect(await wait("blocked")).toEqual(blocked);
    expect(fake.requests).toHaveLength(2);
  }, 15000);
}

test("a saved 3/3 goal can retry without changing its request and time limits", async () => {
  fake.script({ chunks: ["BLOCKED: waiting"] }, { chunks: ["Repaired"] }, met);
  await run(goal());
  const r = await wait("blocked");
  expect((await post(base + "/end", {})).ok).toBe(true);
  const events = box.records()[0]!;
  const snapshot = events.findLast(event => event.type === "desktop_run")!;
  snapshot.progress = { ...r, plan: { ...r.plan, rounds: 3, requests: 300, minutes: 120 }, used: 157,
    attempt: 3, blockReason: "rounds", note: "Round limit reached. Review the evidence." };
  await Bun.write(box.recordFiles()[0]!, events.map(event => JSON.stringify(event) + "\n").join(""));
  expect((await post(base + "/continue", {})).ok).toBe(true);
  expect((await control(r.id, "resume")).ok).toBe(true);
  expect(await wait("complete")).toMatchObject({ id: r.id, attempt: 4, used: 159, plan: { requests: 300, minutes: 120 } });
});

test("a goal can retry beyond three rounds but cannot exceed its token budget", async () => {
  // Different reasons each round: progress, so only the budget stops it.
  const retry = (reason: string) => ({ chunks: [JSON.stringify({ verdict: "retry", reason })] });
  const work = { chunks: ["Work"] };
  fake.script(work, retry("missing the parser"), work, retry("missing the tests"), work, retry("missing the docs"), work, met);
  await run({ ...goal(), tokenLimit: 105 });
  const r = await wait("blocked");
  expect(r).toMatchObject({ used: 7, tokensUsed: 105, attempt: 4, limitReached: true });
  expect((await control(r.id, "resume")).ok).toBe(false);
  expect(fake.requests).toHaveLength(7);
}, 15000);

test("a delayed answer cannot resolve the next decision of the same goal", async () => {
  fake.script({ chunks: ["BLOCKED: Please choose a folder."] }, { chunks: ["BLOCKED: DECISION: Branch name needed."] },
    { chunks: ["Done."] }, met);
  await run(goal());
  const r = await wait("blocked");
  const answer = { text: "Folder A", answerGoal: answerableDecisionKey(r) };
  expect(answer.answerGoal).toBeDefined();
  expect((await post(base + "/messages", answer)).ok).toBe(true);
  const next = await wait("blocked");
  expect(next.id).toBe(r.id);
  expect(answerableDecisionKey(next)).not.toBe(answer.answerGoal);
  expect((await post(base + "/messages", answer)).ok).toBe(false);
  expect((await post(base + "/messages", { ...answer, answerGoal: r.id })).ok).toBe(false);
  expect(await wait("blocked")).toEqual(next);
  expect(fake.requests).toHaveLength(2);
  expect((await post(base + "/messages", { text: "main", answerGoal: answerableDecisionKey(next) })).ok).toBe(true);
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
  await Bun.write(box.work + "/.quartermaster/config.json", JSON.stringify({ checks: [{ name: "fixture", command: "exit 1" }] }));
  const live = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "yolo" });
  base = "/api/sessions/" + ((await live.json()) as any).id;
  fake.script({ chunks: ["Done."] }, { chunks: ["Done again."] }, { chunks: ["Still done."] }, { chunks: ["Never sent."] });
  expect((await run(goal())).status).toBe(202);
  const r = await wait("blocked");
  expect(r.note).toContain("repeated for 3 rounds");
  expect(r).toMatchObject({ attempt: 3, failure: { kind: "checks", count: 3 } });
  expect(fake.requests).toHaveLength(3);
  expect(JSON.stringify(fake.requests[1]!.json.messages)).toContain("did not pass the project checks");
  // Retry counts again from one instead of stopping straight away.
  fake.script({ chunks: ["Fourth try."] }, { chunks: ["Fifth."] }, { chunks: ["Sixth."] });
  expect((await control(r.id, "resume")).ok).toBe(true);
  expect(await wait("blocked")).toMatchObject({ attempt: 6, failure: { count: 3 } });
}, 20000);

test("a goal with no activity is interrupted, but not while a prompt waits for the developer", async () => {
  await app.stop();
  app = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url, QM_RETRY_BASE_MS: "0", QM_GOAL_IDLE_MS: "500" });
  const open = async (permissionLevel: string) => {
    const live = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel });
    base = "/api/sessions/" + ((await live.json()) as any).id;
  };
  await open("ask");
  fake.script({ chunks: [], toolUse: { id: "ask", name: "write", input: { path: "a.txt", content: "a\n" } } });
  const asked = ((await (await run(goal())).json()) as any).progress.id;
  const waiting = async () => (await app.json("/api/sessions")).sessions.find((s: any) => base.endsWith(s.id))?.live?.waitingFor;
  expect(await eventually("the session to wait for a permission", waiting, { timeout: 2_000, interval: 10 })).toEqual({ kind: "permission" });
  await Bun.sleep(1500);
  expect((await app.json(base + "/run")).desktopRun.status).toBe("running");
  expect((await control(asked, "stop")).ok).toBe(true);
  await wait("stopped");

  await open("yolo");
  fake.script({ chunks: ["Working", " on it"], holdLast: true });
  expect((await run(goal())).status).toBe(202);
  const stuck = await wait("blocked");
  expect(stuck).toMatchObject({ blockReason: "interrupted", continueAttempt: true });
  expect(stuck.note).toContain("No activity for 1 s");
  fake.release();
  fake.script({ chunks: ["Done."] }, met);
  expect((await control(stuck.id, "resume")).ok).toBe(true);
  expect((await wait("complete")).id).toBe(stuck.id);
}, 20000);

test("goal workers charge cached and uncached tokens before the chief can start", async () => {
  const plan = goal();
  plan.steps[0]!.jobs = [{ brief: "Inspect the fixture", access: "read" }];
  fake.script({ chunks: ["Worker result"], usage: { input: 21, output: 5, cacheRead: 8, cacheWrite: 6 } });
  expect((await run({ ...plan, tokenLimit: 39 })).status).toBe(202);
  const blocked = await wait("blocked");
  expect(blocked).toMatchObject({ tokensUsed: 40, limitReached: true });
  expect(fake.requests).toHaveLength(1);
  fake.script({ chunks: ["Finished."] }, met);
  expect((await post(base + "/run", { action: "resume", id: blocked.id, limits: { tokenLimit: 70 } })).ok).toBe(true);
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
