import { test, expect } from "bun:test";
import { desktopRunFixture, met } from "./desktop-run-fixture.ts";
import { blankPlan, templates } from "../src/studio.ts";

const t = desktopRunFixture();
const { post, run, control, goal, wait } = t;

test("a goal evaluates its outcome, repairs and audits again", async () => {
  t.fake.script(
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
  expect(t.fake.requests.length).toBe(4);
});
test("a goal respects the token budget even inside tool use", async () => {
  t.fake.script({ chunks: [], toolUse: { name: "read", id: "r", input: { path: "missing" } } });
  expect((await run({ ...goal(), tokenLimit: 15 })).status).toBe(202);
  const r = await wait("blocked");
  expect(t.fake.requests).toHaveLength(1);
  expect((await control(r.id, "resume")).ok).toBe(false);
  expect((await post(t.base + "/run", { action: "resume", id: r.id, limits: { tokenLimit: 15 } })).ok).toBe(false);
  expect((await post(t.base + "/run", { action: "resume", id: r.id, limits: { tokenLimit: 10 } })).ok).toBe(false);
  expect(await wait("blocked")).toMatchObject({ tokensUsed: 15, plan: { tokenLimit: 15 } });
  t.fake.script({ chunks: ["Complete the interrupted round"] }, met);
  expect((await post(t.base + "/run", { action: "resume", id: r.id, limits: { tokenLimit: 60 } })).status).toBe(202);
  const finished = await wait("complete");
  expect(finished).toMatchObject({ id: r.id, attempt: r.attempt, used: 3, tokensUsed: 45, plan: { tokenLimit: 60 } });
  expect(finished.elapsed).toBeGreaterThanOrEqual(r.elapsed);
});
test("pause and resume preserve the goal and reject duplicate starts and stale controls", async () => {
  t.fake.script({ chunks: ["Start", " hold"], holdLast: true }, { chunks: ["Resume"] }, met);
  expect((await run(goal())).ok).toBe(true);
  const r = await wait("running");
  while (!t.fake.requests.length) await Bun.sleep(10);
  expect((await run(goal())).ok).toBe(false);
  expect((await control("old", "stop")).ok).toBe(false);
  expect((await control(r.id, "pause")).ok).toBe(true);
  await wait("paused");
  t.fake.release();
  expect((await control(r.id, "resume")).ok).toBe(true);
  expect((await wait("complete")).id).toBe(r.id);
});
test("interrupting a side turn cancels queued Resume without changing the goal limits", async () => {
  t.fake.script({ chunks: ["Start", " hold"], holdLast: true }, { chunks: ["Side turn", " hold"], holdLast: true });
  expect((await run(goal())).ok).toBe(true);
  const r = await wait("running");
  while (!t.fake.requests.length) await Bun.sleep(10);
  expect((await control(r.id, "pause")).ok).toBe(true);
  const paused = await wait("paused");
  expect((await post(t.base + "/messages", { text: "Explain the result" })).ok).toBe(true);
  while (t.fake.requests.length < 2) await Bun.sleep(10);
  expect((await control("stale", "resume")).ok).toBe(false);
  expect((await post(t.base + "/run", { action: "resume", id: r.id, limits: { minutes: 0 } })).ok).toBe(false);
  expect((await control(r.id, "resume")).status).toBe(202);
  expect((await control(r.id, "resume")).status).toBe(202);
  expect((await t.app.json(t.base + "/run")).desktopRun.resumeQueued).toBe(true);
  expect((await post(t.base + "/interrupt", {})).ok).toBe(true);
  expect(await wait("paused")).toEqual(paused);
  expect(t.fake.requests).toHaveLength(2);
});
test("saved workflow honours a gate and advances only on approval", async () => {
  const plan = structuredClone(templates[1]!);
  plan.steps[0]!.gate = true;
  plan.steps[1]!.jobs = [{ brief: "Find regressions", access: "read" }];
  expect((await post("/api/templates", { plan })).ok).toBe(true);
  expect((await post("/api/templates", { plan })).ok).toBe(false);
  expect((await t.app.json("/api/templates")).saved[0]).toEqual(plan);
  const done = (id: string) => ({ chunks: [], toolUse: { name: "stage_done", id, input: { summary: "Done." } } });
  t.fake.script(done("d1"), { chunks: ["Done"] }, { chunks: ["Unique second stage report"] }, done("d2"), { chunks: ["Complete"] });
  expect((await run(plan)).status).toBe(202);
  await wait("approval");
  expect(t.fake.requests).toHaveLength(2);
  expect((await post(t.base + "/workflow/gate", { stage: plan.steps[0]!.name, decision: "approve" })).ok).toBe(true);
  await wait("complete");
  expect(t.fake.requests).toHaveLength(5);
  expect(JSON.stringify(t.fake.requests[3]!.json)).toContain("Unique second stage report");
});
test("direct read workers have reports in the combined review without a chief request", async () => {
  const plan = blankPlan("workers");
  plan.steps[0]!.jobs = [
    { brief: "Review A", access: "read" },
    { brief: "Review B", access: "read" },
  ];
  t.fake.script({ chunks: ["Report A"] }, { chunks: ["Report B"] });
  expect((await run(plan)).status).toBe(202);
  const r = await wait("complete");
  expect(r.report).toContain("Report A");
  const update = (await t.app.json(t.base)).exchange.find((item: any) => item.kind === "team_update");
  expect(update.reports.map((report: any) => report.brief)).toEqual(["Review A", "Review B"]);
  expect(JSON.stringify(update)).not.toContain("claude-sonnet");
  expect(t.fake.requests.length).toBe(2);
  expect((await t.app.json(t.base + "/combined/" + r.call)).workers).toHaveLength(2);
});

test("a reopened goal cannot treat a missing exit promise as a confirmed exit", async () => {
  t.fake.script({ chunks: ["BLOCKED: waiting for input"] });
  await run(goal());
  const r = await wait("blocked");
  expect((await post(t.base + "/end", {})).ok).toBe(true);
  // Recreate the persisted snapshot after an unsuccessful stop, without
  // leaving a real unkillable process behind in the test environment.
  const events = t.box.records()[0]!;
  const snapshot = events.findLast(event => event.type === "desktop_run")!;
  snapshot.progress = { ...r, blockReason: "unconfirmedExit", note: "Exit pending" };
  await Bun.write(t.box.recordFiles()[0]!, events.map(event => JSON.stringify(event) + "\n").join(""));
  expect((await post(t.base + "/continue", {})).ok).toBe(true);
  expect((await control(r.id, "stop")).ok).toBe(true);
  expect((await wait("blocked")).blockReason).toBe("unconfirmedExit");
  expect((await control(r.id, "resume")).ok).toBe(false);
});

test("a reopened goal retains its request count and waits for explicit resume", async () => {
  t.fake.script(
    { chunks: ["Needs help"] },
    { chunks: ['{"verdict":"blocked","reason":"missing input"}'] },
    { chunks: ["Repaired"] },
    met,
  );
  expect((await run({ ...goal(), tokenLimit: 60 })).ok).toBe(true);
  const r = await wait("blocked");
  expect(r.used).toBe(2);
  expect((await post(t.base + "/end", {})).ok).toBe(true);
  expect((await post(t.base + "/continue", {})).ok).toBe(true);
  expect((await wait("blocked")).id).toBe(r.id);
  expect(t.fake.requests).toHaveLength(2);
  expect((await control(r.id, "resume")).ok).toBe(true);
  expect(await wait("complete")).toMatchObject({ used: 4, tokensUsed: 60 });
});

test("a stage halts at the retry limit and can be stopped without another turn", async () => {
  const plan = structuredClone(templates[1]!);
  plan.steps[0]!.model = "anthropic/claude-haiku-4-5";
  t.fake.script({ chunks: ["No claim"] }, { chunks: ["Still no claim"] });
  expect((await run(plan)).ok).toBe(true);
  const r = await wait("blocked");
  expect(r.attempt).toBe(2);
  expect(t.fake.requests[0]!.json.model).toBe("claude-haiku-4-5");
  expect((await control(r.id, "stop")).ok).toBe(true);
  await wait("stopped");
  expect(t.fake.requests).toHaveLength(2);
});
test("write delegation keeps the patch outside the project until preview and accept", async () => {
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(["git", "-C", t.box.work, ...args]);
    if (result.exitCode !== 0) throw Error(result.stderr.toString());
  };
  git("init", "-q", "-b", "main");
  git("config", "core.autocrlf", "false");
  const file = t.box.work + "/a.txt";
  await Bun.write(file, "before\n");
  git("add", "a.txt");
  git("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-qm", "seed");
  const start = await post("/api/sessions", {
    provider: "anthropic",
    model: "claude-sonnet-4-5",
    cwd: t.box.work,
    permissionLevel: "yolo",
  });
  t.base = "/api/sessions/" + ((await start.json()) as any).id;
  const plan = blankPlan("workers");
  plan.steps[0]!.jobs = [{ brief: "Change a.txt", access: "write" }];
  t.fake.script(
    { chunks: [], toolUse: { id: "inspect", name: "read", input: { path: "a.txt" } } },
    { chunks: [], toolUse: { id: "patch", name: "write", input: { path: "a.txt", content: "after\n" } } },
    { chunks: ["Changed a.txt"] },
  );
  expect((await run(plan)).ok).toBe(true);
  const r = await wait("complete");
  const target = t.base + "/combined/" + r.call;
  const workerId = (await t.app.json(target)).workers[0].workerId;
  const preview = await post(target + "/accept/plan", { workerId });
  if (!preview.ok) throw Error((await preview.text()) + JSON.stringify(await t.app.json(target)) + r.report);
  expect(preview.status).toBe(200);
  expect(await Bun.file(file).text()).toBe("before\n");
  expect((await post(target + "/accept", { planToken: ((await preview.json()) as any).planToken })).ok).toBe(true);
  expect(await Bun.file(file).text()).toBe("after\n");
});
test("a built-in workflow can start from the composer and rejects another active plan", async () => {
  t.fake.script(
    { chunks: [], toolUse: { id: "claim", name: "stage_done", input: { summary: "Scope defined" } } },
    { chunks: ["Ready for approval."] },
  );
  const started = await post(t.base + "/commands/workflow", { argument: "feature Build a local widget" });
  expect(started.status).toBe(202);
  const r = await wait("approval");
  expect(r.plan.request).toBe("Build a local widget");
  expect((await run(goal())).ok).toBe(false);
  expect((await post(t.base + "/workflow/gate", { stage: "Plan", decision: "reject" })).ok).toBe(true);
  await wait("paused");
  expect((await control(r.id, "stop")).ok).toBe(true);
  await wait("stopped");
  expect(t.fake.requests).toHaveLength(2);
});

test("two consecutive automatic Handoffs keep the same goal token budget", async () => {
  const full = { chunks: ["Work done."], usage: { input: 111_000, output: 100 } };
  t.fake.script(full, { chunks: ["First Handoff."] }, full, { chunks: ["Second Handoff."] }, { chunks: ["Ready."] });
  const started = await run({ ...goal(), tokenLimit: 222245 });
  const id = ((await started.json()) as any).progress.id;
  for (let hop = 0; hop < 2; hop++) {
    let next: string | undefined;
    for (let i = 0; i < 150 && !next; i++) {
      next = (await t.app.json(t.base + "/handoff")).handoff?.startedSessionId;
      if (!next) await Bun.sleep(20);
    }
    expect(next).toBeTruthy();
    t.base = "/api/sessions/" + next;
  }
  expect(await wait("paused")).toMatchObject({ id, used: 5, plan: { tokenLimit: 222245 } });
  expect((await control(id, "resume")).ok).toBe(false);
  expect(t.fake.requests).toHaveLength(5);
});

test("a Handoff can exhaust the remaining token budget before starting the next session", async () => {
  t.fake.script({ chunks: ["Work done."], usage: { input: 111_000, output: 100 } }, { chunks: ["Carry over."] });
  expect((await run({ ...goal(), tokenLimit: 111115 })).ok).toBe(true);
  for (let i = 0; i < 150; i++) {
    const result = await t.app.json(t.base + "/handoff");
    if (result.handoff) {
      expect(result.handoff.startedSessionId).toBeNull();
      expect(result.handoff.desktopRun).toMatchObject({ used: 2, status: "paused", plan: { tokenLimit: 111115 } });
      expect(t.fake.requests).toHaveLength(2);
      return;
    }
    await Bun.sleep(20);
  }
  throw Error("No automatic Handoff");
});

test("same-folder handoff carries the goal, without auto-resuming the loop", async () => {
  t.fake.script({ chunks: ["BLOCKED: Clarify the goal"] }, { chunks: ["Carry over the goal."] }, { chunks: ["Understood."] });
  expect((await run(goal())).ok).toBe(true);
  const old = await wait("blocked");
  expect((await post(t.base + "/handoff", {})).ok).toBe(true);
  for (let i = 0; i < 150; i++) {
    if ((await t.app.api(t.base + "/handoff")).ok && (await t.app.json(t.base + "/handoff")).handoff) break;
    await Bun.sleep(20);
  }
  const start = await post(t.base + "/handoff/start", {});
  expect(start.status).toBe(201);
  t.base = "/api/sessions/" + ((await start.json()) as any).id;
  const r = await wait("blocked");
  expect(r.id).toBe(old.id);
  expect(r.used).toBe(old.used);
  expect(t.fake.requests).toHaveLength(3);
});

test("a manual worker assignment can be steered from its chief before the worker finishes", async () => {
  const plan = blankPlan("workers");
  plan.steps[0]!.jobs = [{ brief: "Review A", access: "read" }];
  t.fake.script(
    { chunks: ["Checking ", "the data."], holdLast: true },
    { chunks: ["Changing focus."] },
    { chunks: ["The data is ready."] },
  );
  expect((await run(plan)).status).toBe(202);
  const until = async (count: number) => {
    for (let n = 0; n < 150 && t.fake.requests.length < count; n++) await Bun.sleep(20);
    expect(t.fake.requests.length).toBe(count);
  };
  await until(1);
  expect((await post(t.base + "/queue", { kind: "steer", text: "Focus on data quality", immediate: true })).status).toBe(201);
  await until(2);
  expect(JSON.stringify(t.fake.requests[1]!.json.messages)).toContain("Focus on data quality");
  t.fake.release();
  const result = await wait("complete");
  expect(result.report).toContain("Checking the data.");
  expect(JSON.stringify(t.fake.requests[2]!.json.messages)).toContain("Checking the data.");
  expect((await t.app.json(t.base + "/combined")).calls).toHaveLength(1);
}, 15000);
