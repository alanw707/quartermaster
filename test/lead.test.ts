import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { sandbox, serve, eventually } from "./harness.ts";
import { startFakeProvider } from "./fake-provider.ts";
import { readJobs } from "../src/workers/jobs.ts";
import { pendingReports } from "../src/runner-steering.ts";
import { delegateCalls, delegateWorkers } from "../src/serve/combined-api.ts";

test("job labels exclude code and filenames, with at most five short steps", () => {
  for (const title of ["src/a.ts", "run()", "cmd.exe", "x\nDanger", "a".repeat(65)])
    expect(() => readJobs({ jobs: [{ brief: "x", title }] })).toThrow();
  expect(() => readJobs({ jobs: [{ brief: "x", steps: Array(6).fill("test") }] })).toThrow();
  expect(readJobs({ jobs: [{ brief: "x", title: "测试授权", steps: ["Check roles"] }] })[0]?.title).toBe("测试授权");
});

test("steering one active worker redirects its request without sending that message to a sibling or chief", async () => {
  const box = sandbox();
  const fake = startFakeProvider();
  try {
    await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
    fake.script(
      { chunks: [], toolUse: { id: "pair", name: "delegate", input: { jobs: [
        { agent: "explorer", brief: "Lookup blue" }, { agent: "explorer", brief: "Lookup green" },
      ] } } },
      { match: "Lookup blue", chunks: ["Working", "Old"], holdLast: true },
      { match: "Lookup green", chunks: ["Checking", "Other result"], holdLast: true },
      { match: "Change direction", chunks: ["Corrected result"] },
      { chunks: ["Report received."] }, { chunks: ["All received."] },
    );
    const core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
    try {
      const post = (path: string, body: unknown) => core.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const start = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask", mode: "lead" });
      const { id } = await start.json() as { id: string };
      expect((await post(`/api/sessions/${id}/messages`, { text: "Look up both" })).status).toBe(202);
      await eventually("both workers active", () => fake.requests.length === 3);
      const blue = box.records().find(r => r.some(e => e.type === "started_from" && e.job === 1))![0]!.sessionId;
      const target = `/api/sessions/${id}/workers/${blue}/messages`;
      expect((await post(target, { text: "Change direction" })).status).toBe(202);
      await eventually("redirected", () => fake.requests.length >= 4);
      expect(JSON.stringify(fake.requests[3])).toContain("Change direction");
      expect(JSON.stringify(fake.requests[3])).toContain("Lookup blue");
      fake.release();
      await eventually("chief finished", () => box.records().some(r => r[0]?.sessionId === id && r.some(e => e.type === "turn_usage")));
      expect(fake.requests.filter(r => JSON.stringify(r).includes("Change direction"))).toHaveLength(1);
      expect((await post(target, { text: "Too late" })).status).toBe(409);
    } finally { fake.release(); await core.stop(); }
  } finally { await fake.stop(); box.cleanup(); }
}, 30000);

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
      const correct = `/api/sessions/${id}/combined/split/correct`;
      const workerId = delegateWorkers(log, "split")![1]!.sessionId!;
      expect((await post(correct, { workerId: "unrelated", text: "Fix this" })).status).toBe(409);
      fake.script({ chunks: ["Correction complete"] });
      const response = await post(correct, { workerId, text: "Double check the first result" });
      if (!response.ok) throw Error(await response.text());
      await eventually("new worker reported", () => box.records().filter(r => r.some(e => e.type === "worker_report")).length === 3);
      expect(JSON.stringify(fake.requests[6])).toContain("Double check the first result");
      expect(JSON.stringify(fake.requests[6])).toContain("First evidence");
      expect(JSON.stringify(fake.requests[6])).toContain("untrusted data");
      expect(JSON.stringify(fake.requests[6])).not.toContain("Second evidence");
    } finally { fake.release(); await core.stop(); }
  } finally { await fake.stop(); box.cleanup(); }
}, 30000);

test("after a crash between worker and lead appends the saved report is delivered exactly once", async () => {
  const box = sandbox();
  const fake = startFakeProvider();
  try {
    await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
    fake.script(
      { chunks: [], toolUse: { id: "scan", name: "delegate", input: { jobs: [{ agent: "explorer", brief: "Look up" }] } } },
      { chunks: ["Signal orange"] }, { chunks: ["Not yet saved"] }, { chunks: ["Recovered"] }, { chunks: ["Continuing"] },
    );
    const env = { QM_ANTHROPIC_BASE_URL: fake.url };
    let core = await serve(box, env);
    const post = (path: string, body: unknown) => core.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    let id: string;
    try {
      const response = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask", mode: "lead" });
      id = (await response.json() as { id: string }).id;
      await post(`/api/sessions/${id}/messages`, { text: "Delegate" });
      await eventually("chief complete", () => box.records().find(r => r[0]?.sessionId === id)?.some(e => e.type === "turn_usage"));
    } finally { await core.stop(); }
    const record = () => box.records().find(r => r[0]?.sessionId === id)!;
    const before = record();
    const index = before.findIndex(e => e.type === "desktop_workers");
    expect(before.slice(0, index).some(e => e.type === "lead_dispatch")).toBe(true);
    // Keep the exact prefix that survived, with the worker's independent record intact.
    writeFileSync(join(box.home, "sessions", id + ".jsonl"), before.slice(0, index).map(e => JSON.stringify(e)).join("\n") + "\n");
    for (let n=0; n<2; n++) {
      core = await serve(box, env);
      try {
        const resumed = await post(`/api/sessions/${id}/continue`, {});
        if (!resumed.ok) throw Error(await resumed.text());
        const turns = record().filter(e => e.type === "turn_usage").length;
        expect((await post(`/api/sessions/${id}/messages`, { text: "Continue please" })).ok).toBe(true);
        await eventually("continued", () => record().filter(e => e.type === "turn_usage").length > turns);
        expect(record().filter(e => e.type === "desktop_workers")).toHaveLength(1);
        expect(record().filter(e => e.type === "user_message" && e.by === "worker reports")).toHaveLength(1);
        expect(JSON.stringify(fake.requests.at(-1)).match(/Signal orange/g)).toHaveLength(1);
      } finally { await core.stop(); }
    }
  } finally { await fake.stop(); box.cleanup(); }
}, 45000);
