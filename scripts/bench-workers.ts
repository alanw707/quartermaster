/**
 * bun scripts/bench-workers.ts [pairs]. Replays the same two files with one session or two workers.
 * Uses a loopback scripted provider, fresh Git fixtures, real checks and the serve review API.
 * Times are local orchestration costs. The fake model has no network or thinking delay.
 */
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeProvider, type Script } from "../test/fake-provider.ts";
import { sandbox, serve, type Served } from "../test/harness.ts";

const patches = ["ui/state/worker-review.ts", "test/worker-review.test.ts"].map((path, i) => ({
  path, content: readFileSync(join(import.meta.dir, "..", path), "utf8").replaceAll("\r\n", "\n"), brief: "REVIEW-" + i,
}));

function responses(split: boolean): Script[] {
  const result: Script[] = [];
  if (split) {
    const jobs = patches.map(({ path, brief }) => ({ brief, access: "write", files: [path] }));
    result.push({ chunks: [], toolUse: { id: "call_split", name: "delegate", input: { jobs } } });
  }
  for (const { path, content, brief } of patches) {
    const match = split ? brief : undefined;
    result.push({ chunks: [], match, toolUse: { name: "write", input: { path, content } } });
    if (split) result.push({ chunks: ["Wrote " + path], match });
  }
  result.push({ chunks: ["Done."] });
  return result;
}

async function run(split: boolean) {
  const box = sandbox();
  const fake = startFakeProvider();
  let server: Served | undefined;
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(["git", "-C", box.work, ...args]);
    assert.equal(result.exitCode, 0, result.stderr.toString());
    return result.stdout.toString().trim();
  };
  try {
    assert.equal((await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n")).code, 0);
    git("init", "-q", "-b", "main");
    git("config", "core.autocrlf", "false");
    mkdirSync(join(box.work, ".quartermaster"));
    const checks = [{ name: "review", command: "bun test --timeout 30000 test/worker-review.test.ts", format: "bun" }];
    writeFileSync(join(box.work, ".quartermaster", "config.json"), JSON.stringify({ checks }));
    git("add", "-f", ".quartermaster/config.json");
    git("-c", "user.name=Bench", "-c", "user.email=test@localhost", "commit", "-qm", "fixture");
    fake.script(...responses(split));
    const core = server = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url, QM_MAX_RETRIES: "0", QM_NO_BROWSER: "1" }, crypto.randomUUID());
    const post = async (path: string, body = {}): Promise<any> => {
      const reply = await core.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const text = await reply.text();
      assert(reply.ok, path + " " + text);
      return text ? JSON.parse(text) : {};
    };
    const { id } = await post("/api/sessions", { cwd: box.work, provider: "anthropic", model: "claude-sonnet-4-5", permissionLevel: "yolo" });
    const root = "/api/sessions/" + id;
    const idle = async () => {
      const deadline = performance.now() + 90_000;
      while ((await core.json(root)).session.live?.busy) {
        assert(performance.now() < deadline, "session did not become idle");
        await Bun.sleep(50);
      }
    };
    await idle();
    const start = performance.now();
    await post(root + "/messages", { text: "Add the worker review summary and its tests." });
    await idle();
    const reported = performance.now();
    const route = root + "/combined/call_split";
    const workers = split ? (await core.json(route)).workers : [];
    assert.equal(workers.length, split ? 2 : 0);
    for (const worker of workers) {
      assert.equal(worker.state, "reported");
      const plan = await post(route + "/accept/plan", { workerId: worker.workerId });
      const expected = patches[worker.job - 1]!;
      assert.deepEqual(plan.files.map((file: any) => [file.path, file.result, file.content]), [[expected.path, "applied", expected.content]]);
      assert.equal((await post(route + "/accept", { planToken: plan.planToken })).checks, "started");
      await idle();
    }
    if (!split && !(await core.json(root + "/verdict")).verified) {
      await post(root + "/verify");
      await idle();
    }
    assert.equal((await core.json(root + "/verdict")).verified, true);
    for (const { path, content } of patches) assert.equal(readFileSync(join(box.work, path), "utf8"), content);
    const verified = performance.now();
    for (const { workerId, revision } of workers) await post(route + "/discard", { workerId, revision });
    const cleaned = performance.now();
    assert.equal(git("worktree", "list", "--porcelain").match(/^worktree /gm)?.length, 1);
    assert.equal(git("branch", "--list", "qm/*"), "");
    await post(root + "/end");
    assert.equal(await core.stop(), 0);
    server = undefined;
    const usage = core.child.resourceUsage();
    const records = box.records();
    assert.equal(records.length, workers.length + 1);
    return {
      mode: split ? "chief+2" : "solo", requests: fake.requests.length,
      requestBytes: fake.requests.reduce((sum, r) => sum + r.bytes.length, 0),
      checks: records.flat().filter((e) => e.type === "check_run" && !e.baseline).length,
      reportMs: Math.round(reported - start), verifiedMs: Math.round(verified - start), cleanupMs: Math.round(cleaned - verified),
      coreCpuMs: usage && Math.round(Number(usage.cpuTime.total) / 1000), corePeakBytesWindows: usage?.maxRSS,
    };
  } finally {
    await server?.stop();
    await fake.stop();
    box.cleanup(); // also checks record replay
  }
}

const pairs = Number(process.argv[2] ?? 1);
assert(Number.isSafeInteger(pairs) && pairs > 0);
for (let i = 0; i < pairs; i++) {
  for (const split of [Boolean(i % 2), !Boolean(i % 2)]) console.log(JSON.stringify(await run(split)));
}
