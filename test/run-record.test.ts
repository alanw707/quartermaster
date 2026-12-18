import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";
import { SessionRecord, type SessionEvent } from "../src/record.ts";
import { recordRun, recoverRecordedRun } from "../src/run-record.ts";
import { blankPlan, recordedPlans, recoverRun, runOf, type Plan, type Progress } from "../src/studio.ts";

/**
 * #14: a Plan Run records its plan once, then again only when it changes (`desktop_plan`), and its workers' report
 * by Output Store reference; every reader still rebuilds the same run, and an older record's whole snapshots read.
 */

let box: Sandbox;
const saved = process.env.QM_HOME;
beforeEach(() => {
  box = sandbox();
  process.env.QM_HOME = box.home;
});
afterEach(() => {
  if (saved === undefined) delete process.env.QM_HOME;
  else process.env.QM_HOME = saved;
  box.cleanup();
});

const lines = (path: string) => readFileSync(path, "utf8").split("\n").filter(Boolean);
/** The bytes the record's run events take, and what they took as whole snapshots (each `desktop_run` with the whole run). */
function runBytes(events: SessionEvent[]): { now: number; before: number } {
  const plans = recordedPlans(events);
  let now = 0, before = 0;
  for (const event of events) {
    if (event.type !== "desktop_run" && event.type !== "desktop_plan") continue;
    now += JSON.stringify(event).length + 1;
    if (event.type !== "desktop_run") continue;
    const { planSha256: _plan, reportRef: _report, ...rest } = event;
    before += JSON.stringify({ ...rest, progress: runOf(event, plans, (sha) => readFileSync(`${box.home}/sessions/${events[0]!.sessionId}.outputs/${sha}.txt`, "utf8")) }).length + 1;
  }
  return { now, before };
}

/** A start event and a record to add a run to, as a session's own. */
function record(): SessionRecord {
  const record = new SessionRecord("20261218-000000-abc123");
  record.append("session_start", { sessionId: record.sessionId, provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask" });
  return record;
}
const events = (record: SessionRecord) => lines(record.path).map((line) => JSON.parse(line) as SessionEvent);
const bigGoal = (): Plan => ({ ...blankPlan("goal"), request: "Build the thing. ".repeat(700), criteria: "It works. ".repeat(390) });

test("a run is rebuilt whole from its plan recorded once and its report by reference; a changed plan is recorded again", () => {
  const r = record();
  const run: Progress = { id: "g1", plan: bigGoal(), status: "running", stage: 0, attempt: 1, used: 1, elapsed: 10, note: "Working · round 1" };
  recordRun(r, run);
  recordRun(r, { ...run, attempt: 2, note: "Working · round 2" });
  const report = "## Job 1 of 1 (read)\n" + "Found it. ".repeat(6000);
  const last: Progress = { ...run, attempt: 3, note: "Reviewing", report, evidence: ["checked"], failure: { kind: "retry", detail: "missing", count: 1 } };
  recordRun(r, last);
  recordRun(r, last);
  let recorded = events(r);
  expect(recorded.filter((e) => e.type === "desktop_plan")).toHaveLength(1);
  expect(recorded.filter((e) => e.type === "desktop_run")).toHaveLength(4);
  // The report is not in the record, only its reference; the store has it once.
  expect(readFileSync(r.path, "utf8")).not.toContain("Found it.");
  const ref = recorded.at(-1)!.reportRef as { sha256: string; chars: number };
  expect(ref.chars).toBe(report.length);
  expect(ref.sha256).toMatch(/^[0-9a-f]{64}$/);
  expect(recoverRecordedRun(recorded)).toEqual(last);
  // Without the store, the run comes back without its report rather than not at all.
  expect(recoverRun(recorded)).toEqual({ ...last, report: undefined } as unknown as Progress);

  const raised: Progress = { ...last, plan: { ...last.plan, tokenLimit: 99_000_000 }, report: undefined };
  recordRun(r, raised);
  recorded = events(r);
  expect(recorded.filter((e) => e.type === "desktop_plan")).toHaveLength(2);
  expect(recoverRecordedRun(recorded)).toEqual(raised);
});

test("an older record's whole snapshots still read, its last one taking the counters recorded after it", () => {
  const plan = blankPlan("goal");
  const whole: Progress = { id: "g", plan, status: "paused", stage: 0, attempt: 2, used: 3, elapsed: 1000, note: "Paused", report: "old report" };
  const old = [
    { type: "session_start", time: "", seq: 0, sessionId: "old" },
    { type: "desktop_run", time: "", seq: 1, progress: { ...whole, note: "first" } },
    { type: "desktop_run", time: "", seq: 2, progress: whole },
    { type: "desktop_request", time: "", seq: 3, id: "g", used: 4, elapsed: 1500 },
  ] as SessionEvent[];
  expect(recoverRecordedRun(old)).toEqual({ ...whole, used: 4, elapsed: 1500 });
});

let fake: FakeProvider, app: Served;

test("a 50-round goal records its plan once, resumes after a restart to the same progress, and its record shrinks", async () => {
  fake = startFakeProvider();
  try {
    await box.run(["login", "anthropic"], "sk-ant-local-test-key\n");
    app = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url, QM_RETRY_BASE_MS: "0" });
    const post = (path: string, data: unknown) => app.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
    const started = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask" });
    const base = "/api/sessions/" + ((await started.json()) as { id: string }).id;
    // Each round's audit asks for another with a reason of its own (a repeated one would stop the goal), the last says met.
    const word = (n: number) => String.fromCharCode(97 + (n % 26)) + String.fromCharCode(97 + Math.floor(n / 26));
    const rounds = [];
    for (let n = 0; n < 49; n++) rounds.push({ chunks: [`Attempt ${n + 1}`] }, { chunks: [JSON.stringify({ verdict: "retry", reason: `missing part ${word(n)}` })] });
    rounds.push({ chunks: ["Attempt 50"] }, { chunks: [JSON.stringify({ verdict: "met", evidence: ["Replayed the check"] })] });
    fake.script(...rounds);
    expect((await post(base + "/run", { action: "start", plan: bigGoal() })).status).toBe(202);
    let done: Progress | undefined;
    for (let n = 0; n < 1500 && done?.status !== "complete"; n++) {
      const live = await app.json(base + "/run");
      done = live.busy ? undefined : live.desktopRun;
      if (done?.status !== "complete") await Bun.sleep(20);
    }
    expect(done).toMatchObject({ status: "complete", attempt: 50, used: 100 });

    const recorded = lines(box.recordFiles()[0]!).map((line) => JSON.parse(line) as SessionEvent);
    expect(recorded.filter((e) => e.type === "desktop_plan")).toHaveLength(1);
    const runs = recorded.filter((e) => e.type === "desktop_run").length;
    const { now, before } = runBytes(recorded);
    console.log(`50-round goal: ${runs} desktop_run events, run events ${before} bytes as whole snapshots, ${now} bytes now`);
    expect(now * 10).toBeLessThan(before);
    expect(recoverRecordedRun(recorded)).toEqual(done!);

    // A restart: the session ends with the core, and continued in a new one it reads the same run back.
    expect((await post(base + "/end", {})).ok).toBe(true);
    await app.stop();
    app = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url, QM_RETRY_BASE_MS: "0" });
    expect((await post(base + "/continue", {})).ok).toBe(true);
    expect((await app.json(base + "/run")).desktopRun).toEqual(done);
  } finally {
    fake.release();
    await app?.stop();
    await fake.stop();
  }
}, 90_000);

test("a workers' run's report is read back from the Output Store after a restart, and the team update still shows it", async () => {
  fake = startFakeProvider();
  try {
    await box.run(["login", "anthropic"], "sk-ant-local-test-key\n");
    app = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url, QM_RETRY_BASE_MS: "0" });
    const post = (path: string, data: unknown) => app.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
    const started = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask" });
    const base = "/api/sessions/" + ((await started.json()) as { id: string }).id;
    const plan = blankPlan("workers");
    plan.steps[0]!.jobs = [{ brief: "Review A", access: "read" }, { brief: "Review B", access: "read" }];
    fake.script({ chunks: ["Report A"] }, { chunks: ["Report B"] });
    expect((await post(base + "/run", { action: "start", plan })).status).toBe(202);
    let done: Progress | undefined;
    for (let n = 0; n < 500 && done?.status !== "complete"; n++) {
      const live = await app.json(base + "/run");
      done = live.busy ? undefined : live.desktopRun;
      if (done?.status !== "complete") await Bun.sleep(20);
    }
    expect(done!.report).toContain("Report A");
    const record = readFileSync(box.recordFiles()[0]!, "utf8");
    expect(record).not.toContain(done!.report!);

    expect((await post(base + "/end", {})).ok).toBe(true);
    await app.stop();
    app = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url, QM_RETRY_BASE_MS: "0" });
    const update = (await app.json(base)).exchange.find((item: { kind: string }) => item.kind === "team_update");
    expect(update.reports.map((report: { brief: string }) => report.brief)).toEqual(["Review A", "Review B"]);
    expect((await post(base + "/continue", {})).ok).toBe(true);
    expect((await app.json(base + "/run")).desktopRun).toEqual(done);
  } finally {
    fake.release();
    await app?.stop();
    await fake.stop();
  }
}, 60_000);
