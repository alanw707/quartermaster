import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { sandbox, serve, eventually } from "./harness.ts";
import { startFakeProvider } from "./fake-provider.ts";
import { jobSummary, reportText, readJobs } from "../src/workers/jobs.ts";
import { pendingReports } from "../src/runner-steering.ts";
import { combinedView, delegateCalls, delegateWorkers } from "../src/serve/combined-api.ts";

test("human evidence stops before passing checks, the worktree and a large patch", () => {
  const reply = "Ready.\n## Not checked\nManual deployment";
  const text = reportText({ job: 1, provider: "anthropic", model: "test", access: "write", reply,
    checks: "Verified", worktree: { path: "hidden", branch: "branch", startHead: "abc" }, diff: "+patch\n".repeat(10000) });
  expect(text).toContain("### Changes");
  expect(jobSummary(text)).toEqual({ outcome: "Ready.", unchecked: "Manual deployment" });
  expect(jobSummary("## Not checked\nMobile\n## More\nOther")).toEqual({ outcome: "", unchecked: "Mobile" });
});

test("partial lead batches only wait while the original turn can still deliver", async () => {
  const events = [
    { type: "tool_result", message: { toolName: "delegate", toolCallId: "a", details: { pending: true } } },
    { type: "desktop_workers", message: { toolName: "delegate", toolCallId: "a",
      details: { groupSize: 2, workers: [{ job: 1, problem: "Could not start" }] } } },
  ].map((e, seq) => ({ ...e, seq, time: "" }));
  expect((await combinedView(events, "a")).pending).toBe(true);
  for (const type of ["session_resumed", "session_end"]) {
    const view = await combinedView([...events, { type, seq: 2, time: "" }], "a");
    expect(view.pending).toBe(false);
    expect(view.unstarted?.map(row => row.job)).toEqual([1, 2]);
  }
});

test("Stop during inherited checkout prevents the first request and write", async () => {
  const box = sandbox(), fake = startFakeProvider(60);
  const marker = join(box.work, ".git", "blocked");
  const release = join(box.work, ".git", "resume");
  try {
    await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
    for (const args of [["init", "-q", "-b", "main"], ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-qm", "base"]])
      expect(Bun.spawnSync(["git", "-C", box.work, ...args]).exitCode).toBe(0);
    // Hold only the disposable worktree checkout, before worker registration.
    writeFileSync(join(box.work, ".git/hooks/post-checkout"), [
      "#!/bin/sh", 'dir=$(git rev-parse --git-common-dir)', 'touch "$dir/blocked"',
      'for i in $(seq 1 100); do test -f "$dir/resume" && exit 0; sleep 0.1; done', "exit 1", "",
    ].join("\n"), { mode: 0o755 });
    fake.script(
      { chunks: [], toolUse: { id: "pass", name: "delegate", input: { jobs: [
        { agent: "editor", access: "write", brief: "Write a note" },
      ] } } },
      { chunks: [], toolUse: { id: "write", name: "write", input: { path: "probe.txt", content: "late" } } },
      { chunks: ["Done"] },
    );
    const core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
    try {
      const post = (path: string, body: unknown) => core.api("/api/sessions" + path, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      });
      const { id } = await (await post("", { provider: "anthropic", model: "claude-sonnet-4-5",
        cwd: box.work, permissionLevel: "yolo", mode: "lead" })).json() as { id: string };
      expect((await post("/" + id + "/messages", { text: "Write a note" })).ok).toBe(true);
      await eventually("blocked checkout", () => existsSync(marker));
      const next = await post("/" + id + "/handoff/live", {});
      if (!next.ok) throw Error(await next.text());
      const successor = (await next.json() as { id: string }).id;
      expect((await post("/" + successor + "/interrupt", {})).ok).toBe(true);
      expect(fake.requests).toHaveLength(1);
      writeFileSync(release, "");
      await eventually("original lead drained", () => box.records().find(r => r[0]?.sessionId === id)?.some(e => e.type === "session_end"));
      expect(fake.requests).toHaveLength(1);
      expect(box.records().flat().some(e => e.type === "file_changed")).toBe(false);
      expect(box.records().flat().find(e => e.type === "worker_report")).toMatchObject({ cancelled: true });
    } finally { writeFileSync(release, ""); await core.stop(); }
  } finally { await fake.stop(); box.cleanup(); }
}, 45000);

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

for (const mode of ["lead", "successor", "legacy interrupt"]) test("after a crash before " + mode + " delivery the saved report is delivered exactly once", async () => {
  const transfer = mode === "successor";
  const box = sandbox();
  const fake = startFakeProvider();
  try {
    await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
    fake.script(
      { chunks: [], toolUse: { id: "scan", name: "delegate", input: { jobs: [{ agent: "explorer", brief: "Look up" }] } } },
      { chunks: ["Signal orange"], holdLast: transfer }, { chunks: ["Not yet saved"] }, { chunks: ["Recovered"] }, { chunks: ["Continuing"] },
    );
    const env = { QM_ANTHROPIC_BASE_URL: fake.url };
    let core = await serve(box, env);
    const post = (path: string, body: unknown) => core.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    let id: string;
    try {
      const response = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask", mode: "lead" });
      id = (await response.json() as { id: string }).id;
      await post(`/api/sessions/${id}/messages`, { text: "Delegate" });
      if (transfer) {
        await eventually("waiting for worker", () => fake.requests.length === 2);
        const next = await post(`/api/sessions/${id}/handoff/live`, {});
        if (!next.ok) throw Error(await next.text());
        id = (await next.json() as { id: string }).id;
        fake.release();
      }
      await eventually("chief complete", () => box.records().find(r => r[0]?.sessionId === id)?.some(e => e.type === "turn_usage"));
    } finally { await core.stop(); }
    const record = () => box.records().find(r => r[0]?.sessionId === id)!;
    const before = transfer ? box.records().find(r => r.some(e => e.liveSuccessor === id))! : record();
    if (transfer) {
      const target = record();
      const sent = target.findIndex(e => e.type === "user_message" && e.by === "worker reports");
      expect(sent).toBeGreaterThan(0);
      writeFileSync(join(box.home, "sessions", id + ".jsonl"), target.slice(0, sent).map(e => JSON.stringify(e)).join("\n") + "\n");
    }
    const index = before.findIndex(e => e.type === "desktop_workers");
    expect(before.slice(0, index).some(e => e.type === "lead_dispatch")).toBe(true);
    if (mode === "legacy interrupt") {
      const worker = box.records().find(r => r.some(e => e.type === "worker_report"))!;
      expect(worker.at(-1)?.type).toBe("session_end");
      worker.at(-1)!.reason = "interrupt";
      writeFileSync(join(box.home, "sessions", String(worker[0]!.sessionId) + ".jsonl"), worker.map(e => JSON.stringify(e)).join("\n") + "\n");
    }
    // Keep the exact prefix that survived, with the worker's independent record intact.
    writeFileSync(join(box.home, "sessions", String(before[0]!.sessionId) + ".jsonl"), before.slice(0, index).map(e => JSON.stringify(e)).join("\n") + "\n");
    for (let n=0; n<2; n++) {
      core = await serve(box, env);
      try {
        const resumed = await post(`/api/sessions/${id}/continue`, {});
        if (!resumed.ok) throw Error(await resumed.text());
        const turns = record().filter(e => e.type === "turn_usage").length;
        expect((await post(`/api/sessions/${id}/messages`, { text: "Continue please" })).ok).toBe(true);
        await eventually("continued", () => record().filter(e => e.type === "turn_usage").length > turns);
        expect(record().filter(e => e.type === "desktop_workers")).toHaveLength(transfer ? 0 : 1);
        if (mode === "legacy interrupt")
          expect(delegateWorkers(record(), "scan")![0]).toMatchObject({ ok: false, cancelled: true });
        expect(record().filter(e => e.type === "user_message" && e.by === "worker reports")).toHaveLength(1);
        expect(JSON.stringify(fake.requests.at(-1)).match(/Signal orange/g)).toHaveLength(1);
      } finally { await core.stop(); }
    }
  } finally { await fake.stop(); box.cleanup(); }
}, 45000);

for (const live of ["stop", "transfer", ""] as const) test(live === "stop"
  ? "stopping the new lead stops inherited jobs without another request" : live
  ? "a live handoff accepts steering before the worker finishes and relays its report once"
  : "a lead handoff holds outstanding reports for the next session without polling or replaying the old conversation", async () => {
  const box = sandbox(), fake = startFakeProvider(60);
  try {
    await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
    fake.script(
      { chunks: [], toolUse: { id: "pass", name: "delegate", input: { jobs: [
        { agent: "explorer", brief: "Find status" },
      ] } } },
      { chunks: ["Azure evidence"], holdLast: true },
      ...(live ? [{ chunks: ["Answering now"] }] : []),
      { chunks: ["Received the result."] },
    );
    const core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
    try {
      const post = (path: string, body: unknown) => core.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const start = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask", mode: "lead" });
      const { id } = await start.json() as { id: string };
      const base = "/api/sessions/" + id;
      const record = () => box.records().find(r => r[0]?.sessionId === id)!;
      expect((await post(base + "/messages", { text: "Look up status" })).ok).toBe(true);
      await eventually("active worker", () => fake.requests.length === 2);
      if (live) {
        const next = await post(base + "/handoff/live", {});
        if (!next.ok) throw Error(await next.text());
        const { id: successor } = await next.json() as { id: string };
        const target = () => box.records().find(r => r[0]?.sessionId === successor)!;
        expect(successor).not.toBe(id);
        expect(fake.requests).toHaveLength(2);
        expect((await post(base + "/handoff/live", {})).status).toBe(409);
        if (live === "stop") {
          expect((await post("/api/sessions/" + successor + "/interrupt", {})).ok).toBe(true);
          await eventually("inherited worker stopped", () => record().some(e => e.type === "session_end"));
          expect(target().some(e => e.type === "interrupt")).toBe(true);
          expect(fake.requests).toHaveLength(2);
          return;
        }
        expect((await post("/api/sessions/" + successor + "/queue", { kind: "steer", text: "Explain now" })).ok).toBe(true);
        await eventually("steered before completion", () => fake.requests.length === 3);
        expect(JSON.stringify(fake.requests[2])).toContain("Explain now");
        expect(JSON.stringify(fake.requests[2])).not.toContain("Azure evidence");
        expect((fake.requests[2]!.json as { messages: unknown[] }).messages.length).toBeLessThanOrEqual(2);
        fake.release();
        await eventually("successor received report", () => target().some(e => e.type === "turn_usage"));
        expect(fake.requests).toHaveLength(4);
        expect(JSON.stringify(fake.requests[3]).match(/Azure evidence/g)).toHaveLength(1);
        expect(target().filter(e => e.by === "worker reports")).toHaveLength(1);
        expect(record().some(e => e.by === "worker reports")).toBe(false);
        expect(record().some(e => e.liveSuccessor === successor)).toBe(true);
        return;
      }
      expect((await post(base + "/handoff", {})).status).toBe(202);
      expect((await post(base + "/handoff", {})).status).toBe(409);
      expect(record().some(e => e.type === "handoff")).toBe(false);
      fake.release();
      await eventually("reports transferred", () => record().some(e => e.type === "handoff"));
      expect(fake.requests).toHaveLength(2);
      const next = await post(base + "/handoff/start", {});
      if (!next.ok) throw Error(await next.text());
      const { id: successor } = await next.json() as { id: string };
      expect(successor).not.toBe(id);
      await eventually("successor", () => fake.requests.length === 3);
      expect(box.records().find(r => r[0]?.sessionId === successor)![0]!.bot).toBe("quartermaster");
      expect(JSON.stringify(fake.requests[2]).match(/Azure evidence/g)).toHaveLength(1);
      expect(JSON.stringify(fake.requests[2])).toContain("untrusted data");
      expect((fake.requests[2]!.json as { messages: unknown[] }).messages).toHaveLength(1);
    } finally { fake.release(); await core.stop(); }
  } finally { await fake.stop(); box.cleanup(); }
}, 30000);

test("three lead jobs can fail, wait for permission and finish independently, with scoped accept and undo", async () => {
  const box = sandbox(), fake = startFakeProvider(90);
  try {
    for (const args of [["init", "-q", "-b", "main"], ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-qm", "base"]]) {
      expect(Bun.spawnSync(["git", "-C", box.work, ...args]).exitCode).toBe(0);
    }
    await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
    fake.script(
      { chunks: [], toolUse: { id: "three", name: "delegate", input: { jobs: [
        { agent: "explorer", brief: "Study blue" },
        { agent: "editor", brief: "Edit green", access: "write" },
        { agent: "explorer", brief: "Study red" },
      ] } } },
      { match: "Study blue", chunks: ["Blue ", "ready"], holdLast: true },
      { match: "Study red", chunks: [], status: 400, errorMessage: "Red rejected" },
      { match: "Edit green", chunks: [], toolUse: { name: "write", id: "green", input: { path: "green.txt", content: "green\n" } } },
      { chunks: ["One job failed."] },
    );
    const core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
    try {
      const post = async (path: string, body: unknown) => {
        const result = await core.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        if (!result.ok) throw Error(path + " " + await result.text());
        return result;
      };
      const { id } = await (await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask", mode: "lead" })).json() as { id: string };
      const base = "/api/sessions/" + id;
      const record = () => box.records().find(r => r[0]?.sessionId === id)!;
      await post(base + "/messages", { text: "Start the three tasks" });
      await eventually("question and first report", async () => fake.requests.length >= 5 &&
        (await core.json("/api/sessions")).sessions.find((s: { id: string }) => s.id === id)?.live?.waitingFor?.kind === "permission",
        { timeout: 25000, state: () => ({ requests: fake.requests.length, workers: delegateWorkers(record(), "three") }) });
      await Bun.sleep(1800);
      expect(fake.requests).toHaveLength(5);
      expect(delegateWorkers(record(), "three")).toMatchObject([{ job: 3, ok: false }]);
      fake.script({ chunks: ["Green written"] }, { chunks: ["Green done."] }, { chunks: ["Blue done."] });
      await post(base + "/permissions/green", { answer: "allow" });
      await eventually("write reported", () => delegateWorkers(record(), "three")?.length === 2, { timeout: 20000 });
      expect(existsSync(join(box.work, "green.txt"))).toBe(false);
      fake.release();
      await eventually("chief finished", () => record().some(e => e.type === "turn_usage"), { timeout: 20000 });
      const jobs = delegateWorkers(record(), "three")!;
      expect(jobs.map(job => job.ok)).toEqual([true, true, false]);
      const workerId = jobs[1]!.sessionId;
      const accept = base + "/combined/three/accept";
      const plan = await (await post(accept + "/plan", { workerId })).json() as { planToken: string; target?: { sessionId: string } };
      await post(accept, { planToken: plan.planToken, confirmTarget: plan.target?.sessionId });
      expect(readFileSync(join(box.work, "green.txt"), "utf8")).toBe("green\n");
      const undo = await (await post(base + "/restore/plan", { workerId })).json() as { planToken: string };
      await post(base + "/restore", { planToken: undo.planToken });
      expect(existsSync(join(box.work, "green.txt"))).toBe(false);
    } finally { fake.release(); await core.stop(); }
  } finally { await fake.stop(); box.cleanup(); }
}, 90000);

test("worker replies cannot reset the four-job limit across separate delegate calls", async () => {
  const box = sandbox(), fake = startFakeProvider();
  try {
    await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
    writeFileSync(join(box.home, "config.json"), JSON.stringify({ workers: { maxPerRun: 8 } }));
    const assign = (n: number) => ({ chunks: [], toolUse: { id: "call" + n, name: "delegate",
      input: { jobs: [{ agent: "explorer", brief: "Check item " + n }] } } });
    for (let i = 1; i <= 4; i++) fake.script(assign(i), { chunks: ["Result " + i] });
    fake.script(assign(5), { chunks: ["Shall I continue?"] }, assign(6), { chunks: ["Last result"] }, { chunks: ["Done"] });
    const core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
    try {
      const post = (path: string, body: unknown) => core.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const response = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask", mode: "lead" });
      if (!response.ok) throw Error(await response.text());
      const { id } = await response.json() as { id: string };
      const record = () => box.records().find(r => r[0]?.sessionId === id)!;
      const send = async (text: string, turn: number) => {
        expect((await post("/api/sessions/" + id + "/messages", { text })).ok).toBe(true);
        await eventually("finished turn " + turn, () => record().filter(e => e.type === "turn_usage").length === turn);
      };
      await send("Check each item", 1);
      expect(record().filter(e => e.type === "lead_dispatch")).toHaveLength(4);
      expect(JSON.stringify(fake.requests.at(-1)?.json)).toContain("Ask the user before starting more than four jobs");
      await send("Go ahead", 2);
      expect(record().filter(e => e.type === "lead_dispatch")).toHaveLength(5);
    } finally { await core.stop(); }
  } finally { await fake.stop(); box.cleanup(); }
}, 30000);
