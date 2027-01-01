import { test, expect, beforeEach, afterEach } from "bun:test";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { eventually, sandbox, serve, type Sandbox, type Served } from "./harness.ts";
import { blankPlan, type Plan, type Progress } from "../src/studio.ts";

export function desktopRunFixture() {
  let fake: FakeProvider, box: Sandbox, app: Served, base: string;
  const post = (path: string, data: unknown) =>
    app.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
  const run = (plan: Plan) => post(base + "/run", { action: "start", plan });
  const control = (id: string, action: string) => post(base + "/run", { action, id });
  const goal = () => ({ ...blankPlan("goal"), request: "Complete the fixture", criteria: "A correct result" });
  async function wait(status: string) {
    let r: Progress | undefined;
    return eventually(`desktop run to reach ${status}`, async () => {
      const live = await app.json(base + "/run");
      r = live?.desktopRun;
      return r?.status === status && (!live.busy || status === "running") ? r : undefined;
    }, { state: () => `${r?.status}: ${r?.note}` });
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
  return { post, run, control, goal, wait,
    get fake() { return fake; }, get box() { return box; },
    get app() { return app; }, set app(value: Served) { app = value; },
    get base() { return base; }, set base(value: string) { base = value; },
  };
}

export const met = { chunks: [JSON.stringify({ verdict: "met", evidence: ["Replayed the check"] })] };
