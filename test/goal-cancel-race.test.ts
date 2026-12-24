import { test, expect, beforeEach, afterEach } from "bun:test";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { eventually, sandbox, serve, type Sandbox, type Served } from "./harness.ts";
import { blankPlan, type Plan, type Progress } from "../src/studio.ts";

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

test("cancel after queued resume was consumed returns a conflict", async () => {
  fake.script({ chunks: ["BLOCKED: Need input."] }, { chunks: ["Side", " reply"], holdLast: true }, { chunks: ["Retry", " done"], holdLast: true });
  await run(goal());
  const { id } = await wait("blocked");
  await post(base + "/messages", { text: "Side question" });
  await eventually("side reply", () => fake.requests.length === 2);
  expect((await control(id, "resume")).status).toBe(202);
  expect((await app.json(base + "/run")).desktopRun.resumeQueued).toBe(true);
  fake.release();
  await eventually("resumed", () => fake.requests.length === 3);
  expect((await control(id, "cancelResume")).status).toBe(409);
});
