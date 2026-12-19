import { test, expect, afterEach } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { eventually, sandbox, serve, type Sandbox, type Served } from "./harness.ts";
import { blankPlan, runStatus, type Plan, type Progress } from "../src/studio.ts";

/**
 * #107, Phase 3: one goal through every interruption the desktop app can give it, in one trial.
 *
 * First the interruptions: a delegation, repeated side tasks, a pending approval, a provider
 * disconnect and a restart of the core. After each one the goal keeps its id, its criteria and its
 * limits, its counters only ever grow, it goes back to its open work, and work that is not yet
 * verified (open tasks, checks not yet passing) is never counted as passed.
 *
 * Then each limit in turn: the shared request budget, the repeated-failure round guard, a worker's
 * time limit and the goal's own token budget. Each stops the goal (or the worker) where it stands,
 * and none is ever raised except by the developer's own explicit action.
 */

let fake: FakeProvider, box: Sandbox, app: Served, base: string;
afterEach(async () => {
  fake.release();
  await app.stop();
  await fake.stop();
  box.cleanup();
});

const env = () => ({ QM_ANTHROPIC_BASE_URL: fake.url, QM_RETRY_BASE_MS: "0", QM_MAX_RETRIES: "0" });
const post = (path: string, data: unknown) =>
  app.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
const control = (id: string, action: string, limits?: unknown) => post(base + "/run", { action, id, ...(limits ? { limits } : {}) });
const progress = async (): Promise<Progress> => (await app.json(base + "/run")).desktopRun;
/** The live session as a newly opened event stream gives it: its waiting prompt or budget question too. */
async function live(): Promise<any> {
  const response = await app.api(base + "/events");
  const reader = response.body!.getReader();
  let text = "";
  while (!text.includes("\n")) {
    const { value, done } = await reader.read();
    if (done) break;
    text += new TextDecoder().decode(value);
  }
  await reader.cancel();
  return JSON.parse(text.slice(0, text.indexOf("\n"))).session;
}
let seen: unknown;
const requests = (count: number) => eventually(`${count} provider requests`, async () => {
  seen = { requests: fake.requests.length, live: await live() };
  return fake.requests.length >= count;
}, { timeout: 10_000, interval: 20, state: () => seen });
const prompt = (n: number) => JSON.stringify(fake.requests[n - 1]!.json.messages);
/** Only the newest message of request `n`: what that request itself added, not the history before it. */
const newest = (n: number) => JSON.stringify(fake.requests[n - 1]!.json.messages.at(-1));
async function wait(status: Progress["status"]): Promise<Progress> {
  let r: Progress | undefined;
  for (let n = 0; n < 500; n++) {
    const state = await app.json(base + "/run");
    r = state?.desktopRun;
    if (r?.status === status && (!state.busy || status === "running")) return r!;
    await Bun.sleep(20);
  }
  throw Error("Waiting for " + status + " got " + r?.status + " " + r?.note);
}

const tasks = (id: string, status: string) => ({
  chunks: [], toolUse: { id, name: "tasks", input: { items: [{ content: "Write the result file", status }] } },
});

test("one goal keeps its criteria and limits through side tasks, approval, delegation, disconnect and restart, then stops at each limit", async () => {
  fake = startFakeProvider();
  box = sandbox();
  await box.run(["login", "anthropic"], "sk-ant-local-test-key\n");
  // A required check that fails until the flag exists: an unresolved check the goal must never count as passed.
  const flag = join(box.work, "..", "pass");
  await Bun.write(box.work + "/.quartermaster/config.json", JSON.stringify({ checks: [
    { name: "fixture", command: "Get-Content ../pass" },
  ] }));
  app = await serve(box, env());
  const started = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask" });
  expect(started.status).toBe(201);
  base = "/api/sessions/" + ((await started.json()) as any).id;

  const plan: Plan = {
    ...blankPlan("goal"),
    request: "Complete the fixture",
    criteria: "result.txt holds the result\nThe fixture check passes",
    // Small enough to spend without reaching the context threshold that would start a Handoff.
    tokenLimit: 2_000,
  };
  plan.steps[0]!.jobs = [{ brief: "Inspect the fixture", access: "read" }];
  const original = structuredClone(plan);
  let last: Progress | undefined;
  /** After every interruption: the same goal, the same plan, counters that never went back, nothing verified early. */
  const kept = (r: Progress) => {
    expect(r.plan).toEqual(original);
    if (last) {
      expect(r.id).toBe(last.id);
      expect(r.used).toBeGreaterThanOrEqual(last.used);
      expect(r.attempt).toBeGreaterThanOrEqual(last.attempt);
      expect(r.elapsed).toBeGreaterThanOrEqual(last.elapsed);
      expect(r.tokensUsed ?? 0).toBeGreaterThanOrEqual(last.tokensUsed ?? 0);
    }
    expect(r.status).not.toBe("complete");
    expect(r.evidence ?? []).toEqual([]);
    last = r;
    return r;
  };
  /** The app's own Verification state: checks not yet passing are never shown as passed. */
  const verified = async () => ((await app.json(base + "/verdict")) as { verified: boolean }).verified;
  /** A pending approval: the goal waits for it, still running, without sending a request. */
  const approval = async (name: string) => {
    const asked = await eventually(name + " permission prompt", async () => (await live())?.permission, { timeout: 10_000, interval: 10 });
    expect(asked.name).toBe(name);
    const sent = fake.requests.length;
    await Bun.sleep(300);
    expect(fake.requests).toHaveLength(sent);
    expect(kept(await progress()).status).toBe("running");
    return asked;
  };
  /** The goal went back to its open work: the round's own continuation prompt, the newest message, carries the original request and criteria. */
  const backToWork = (n: number, openTasks: boolean) => {
    const text = newest(n);
    expect(text).toContain("Pursue this goal");
    expect(text).toContain(original.request);
    expect(text).toContain("result.txt holds the result");
    expect(text).toContain("The fixture check passes");
    if (openTasks) expect(text).toContain("1 unfinished task(s)");
  };

  // ── Interruption 1: a delegation. The goal's worker runs first, then round 1 opens a task. ──
  fake.script(
    { chunks: ["Worker report: the fixture is empty."] },                 // 1 worker
    tasks("open", "pending"),                                            // 2 round 1
    { chunks: ["Working", " on it"], holdLast: true },                   // 3 held: side task 1 arrives
    { chunks: ["Side task one done."] },                                 // 4
  );
  expect((await post(base + "/run", { action: "start", plan })).status).toBe(202);
  // ── Interruption 2: the first pending approval. The goal's first turn runs the project check's baseline, which asks to run its command. ──
  const check = await approval("shell");
  expect(check.description).toContain('the check "fixture"');
  expect((await post(base + "/permissions/" + check.toolCallId, { answer: "always" })).ok).toBe(true);
  await requests(3);
  expect(prompt(1)).toContain("Inspect the fixture");
  expect(prompt(2)).toContain("Worker report: the fixture is empty.");
  kept(await progress());

  // ── Interruption 3: a side task steered into the running round. ──
  fake.script(
    { chunks: [], toolUse: { id: "w1", name: "write", input: { path: "result.txt", content: "result\n" } } }, // 5 round 2: asks
    { chunks: ["Wrote result.txt."] },                                   // 6
    { chunks: ["Partial"], dropMidStream: true },                        // 7 round 3: disconnect
  );
  expect((await post(base + "/queue", { kind: "steer", immediate: true, text: "Side task one: check the logs" })).status).toBe(201);
  await requests(5);
  expect(prompt(4)).toContain("Side task one: check the logs");
  backToWork(5, true);
  expect(kept(await progress()).openTasks).toBe(1);
  expect(await verified()).toBe(false);

  // ── Interruption 4: a second pending approval, for the round's own edit. ──
  const asked = await approval("write");
  expect((await post(base + "/permissions/" + asked.toolCallId, { answer: "allow" })).ok).toBe(true);
  await eventually("the approved write", () => existsSync(box.work + "/result.txt"), { timeout: 5_000, interval: 10 });
  expect(readFileSync(box.work + "/result.txt", "utf8")).toBe("result\n");

  // ── Interruption 5: the provider disconnects mid-reply. ──
  await requests(7);
  const dropped = kept(await wait("blocked"));
  expect(dropped).toMatchObject({ blockReason: "interrupted", openTasks: 1 });
  expect(runStatus(dropped)).toBe("Goal interrupted");
  backToWork(7, true);
  expect(await verified()).toBe(false);

  // ── Interruption 6: a second side task, with Retry queued behind it. ──
  fake.script(
    { chunks: ["Summary", " of the logs."], holdLast: true },            // 8 side task 2
    tasks("closed", "done"),                                             // 9 resumed round
    { chunks: ["Result", " ready"], holdLast: true },                    // 10 held: restart
  );
  expect((await post(base + "/messages", { text: "Side task two: summarise the logs" })).ok).toBe(true);
  await requests(8);
  expect((await control(dropped.id, "resume")).status).toBe(202);
  expect((await progress()).resumeQueued).toBe(true);
  fake.release();
  await requests(10);
  expect(prompt(8)).toContain("Side task two: summarise the logs");
  backToWork(9, true);
  await eventually("the closed task", async () => (await progress()).openTasks === 0, { timeout: 5_000, interval: 10 });
  const beforeRestart = kept(await progress());

  // ── Interruption 7: the core restarts mid-reply. ──
  await app.stop();
  fake.release();
  // The restarted core also has a shared budget of one request, already spent: the first limit below.
  const home = join(box.home, "config.json");
  const settings = existsSync(home) ? JSON.parse(readFileSync(home, "utf8")) : {};
  const budgets = { session: { amount: 1, unit: "requests" } };
  writeFileSync(home, JSON.stringify({ ...settings, budgets }));
  app = await serve(box, env());
  expect((await post(base + "/continue", {})).ok).toBe(true);
  const reopened = kept(await wait("paused"));
  expect(reopened).toMatchObject({ id: beforeRestart.id, openTasks: 0 });
  expect(reopened.used).toBe(beforeRestart.used);
  // The reply held at the restart is charged as it stops; the total never goes back.
  expect(reopened.tokensUsed!).toBeGreaterThanOrEqual(beforeRestart.tokensUsed!);
  await Bun.sleep(300);
  expect(fake.requests).toHaveLength(10); // A restart never resumes by itself.
  expect(await verified()).toBe(false);

  // ── Limit 1: the shared request budget. The goal waits for the developer; nothing raises it. ──
  fake.script(
    { chunks: ["Result ready."] },                                       // 11 check fails (1)
    { chunks: ["Result still ready."] },                                 // 12 check fails (2)
    { chunks: ["Result ready again."] },                                 // 13 check fails (3): repeated
  );
  expect((await control(reopened.id, "resume")).status).toBe(202);
  const budget = await eventually("the budget question", async () => (await live())?.budget, { timeout: 10_000, interval: 10 });
  expect(budget).toMatchObject({ scope: "session", unit: "requests", limit: 1 });
  await Bun.sleep(300);
  expect(fake.requests).toHaveLength(10);
  expect(kept(await progress()).status).toBe("running");
  expect(JSON.parse(readFileSync(home, "utf8")).budgets).toEqual(budgets);
  expect((await post(base + "/budget", { answer: "raise", by: 100 })).ok).toBe(true);
  backToWork((await requests(11), 11), false);

  // ── Limit 2: rounds. The same check failure three rounds in a row stops the goal; failing checks never pass. ──
  const repeated = kept(await wait("blocked"));
  expect(fake.requests).toHaveLength(13);
  expect(repeated.note).toContain("repeated for 3 rounds");
  expect(repeated.failure).toMatchObject({ kind: "checks", count: 3 });
  expect(prompt(12)).toContain("did not pass the project checks");
  expect(await verified()).toBe(false);
  expect(JSON.parse(readFileSync(home, "utf8")).budgets).toEqual(budgets);

  // ── Limit 3: a delegated worker's time limit. It stops the worker at its limit, not the goal's budget. ──
  await Bun.write(flag, "yes");
  fake.script(
    { chunks: [], toolUse: { id: "d1", name: "delegate", input: { jobs: [{ brief: "JOB-TIME: look.", timeLimitMinutes: 0.02 }] } } },  // 14
    { chunks: ["Looking", ""], toolUse: { id: "m1", name: "ls", input: {} }, match: "JOB-TIME", holdLast: true },                   // 15 worker
    { chunks: ["Verified the result."], usage: { input: 2_000, output: 5 } },                                                       // 16 spends the budget
  );
  expect((await control(repeated.id, "resume")).status).toBe(202);
  await requests(15);
  await Bun.sleep(1_500); // Past the worker's 1.2 s while its reply is held.
  fake.release();

  // ── Limit 4: the goal's token budget. Passing checks after the budget is spent still do not complete it. ──
  const spent = kept(await wait("blocked"));
  expect(fake.requests).toHaveLength(16);
  expect(prompt(16)).toContain("Stopped at its time limit of 0.02 minutes");
  expect(spent).toMatchObject({ limitReached: true, blockReason: "limit" });
  expect(spent.tokensUsed!).toBeGreaterThanOrEqual(original.tokenLimit!);
  expect(runStatus(spent)).toBe("Token budget reached");
  // The checks pass now, but a goal at its budget is not complete: the audit has not run.
  expect(await verified()).toBe(true);
  // Refused for the budget itself, not for some other reason such as a busy session.
  const refused = async (limits: unknown, why: string) => {
    const response = await control(spent.id, "resume", limits);
    const body = await response.text();
    expect(response.status).toBe(400);
    expect(body).toContain(why);
  };
  await refused(undefined, "Token budget reached. Raise the total in Progress.");
  await refused({ tokenLimit: original.tokenLimit }, "Token budget reached. Raise the total in Progress.");
  await refused({ tokenLimit: 1 }, "at least as large as the current budget");
  await Bun.sleep(300);
  expect(fake.requests).toHaveLength(16);
  expect(kept(await progress())).toMatchObject({ status: "blocked", limitReached: true });

  // Only the developer's explicit raise goes on; the audit then completes the same goal.
  fake.script({ chunks: [JSON.stringify({ verdict: "met", evidence: ["result.txt holds result", "fixture passed"] })] });
  expect((await control(spent.id, "resume", { tokenLimit: 5_000 })).status).toBe(202);
  const done = await wait("complete");
  expect(done).toMatchObject({ id: spent.id, plan: { ...original, tokenLimit: 5_000 }, evidence: ["result.txt holds result", "fixture passed"] });
  expect(fake.requests).toHaveLength(17);
}, 90_000);
