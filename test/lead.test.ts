import { expect, test } from "bun:test";
import { sandbox, serve, eventually } from "./harness.ts";
import { startFakeProvider } from "./fake-provider.ts";
import { pendingReports } from "../src/runner-steering.ts";
import { delegateCalls, delegateWorkers } from "../src/serve/combined-api.ts";

test("a lead sleeps without inference, can answer a steer, and receives each independent report once", async () => {
  const box = sandbox();
  const fake = startFakeProvider();
  try {
    await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
    fake.script(
      { chunks: [], toolUse: { id: "split", name: "delegate", input: { jobs: [
        { agent: "explorer", brief: "Slow lookup" }, { agent: "explorer", brief: "Quick lookup" },
      ] } } },
      { match: "Slow lookup", chunks: ["Second evidence"], holdLast: true },
      { match: "Quick lookup", chunks: ["First evidence"] },
      { chunks: ["One reported."] },
      { chunks: ["I can answer you."] },
      { chunks: ["Both reported."] },
    );
    const core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
    try {
      const post = (path: string, body: unknown) => core.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const start = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask", mode: "lead" });
      if (!start.ok) throw Error(await start.text());
      expect(start.status).toBe(201);
      const { id } = await start.json() as { id: string };
      const record = () => box.records().find(r => r[0]?.sessionId === id)!;
      expect(record()[0]!.bot).toBe("quartermaster");
      expect((await post(`/api/sessions/${id}/messages`, { text: "Do two lookups" })).status).toBe(202);
      await eventually("first report", () => fake.requests.length >= 4);
      const first = JSON.stringify(fake.requests[3]);
      expect(first).toContain("First evidence");
      expect(first).toContain("untrusted data");
      expect(first).not.toContain("Second evidence");
      expect(delegateWorkers(record(), "split")?.map(w => w.job)).toEqual([2]);
      await Bun.sleep(500);
      expect(fake.requests).toHaveLength(4);
      expect((await post(`/api/sessions/${id}/queue`, { kind: "steer", text: "Explain now" })).ok).toBe(true);
      await eventually("lead answers while worker is active", () => fake.requests.length === 5);
      expect(JSON.stringify(fake.requests[4])).toContain("Explain now");
      fake.release();
      await eventually("turn finished", () => record().some(e => e.type === "turn_usage"));
      expect(fake.requests).toHaveLength(6);
      expect(JSON.stringify(fake.requests[5])).toContain("Second evidence");
      expect(delegateWorkers(record(), "split")?.map(w => w.job)).toEqual([1, 2]);
      expect(delegateCalls(record()).map(call => call.workers)).toEqual([2]);
      const log = record();
      const crash = log.findLastIndex(e => e.type === "desktop_workers");
      expect(pendingReports(log.slice(0, crash + 1), 100000)).toHaveLength(1);
      expect(pendingReports(log, 100000)).toEqual([]);
    } finally { fake.release(); await core.stop(); }
  } finally { await fake.stop(); box.cleanup(); }
}, 30000);
