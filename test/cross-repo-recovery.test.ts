import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { planOf } from "../src/plan-draft.ts";
import { startFakeProvider } from "./fake-provider.ts";
import { eventually, sandbox, serve } from "./harness.ts";

// A plan sent to another repository, across a crash of the app: resumed there, never sent twice, each worker's
// changes accepted with a commit between, the target's checks run and an accepted change restored.
test("a delegated plan survives a crash, is not sent twice, and its changes are accepted, checked and restored in the target", async () => {
  const box = sandbox();
  const fake = startFakeProvider();
  const env = { QM_ANTHROPIC_BASE_URL: fake.url };
  let core = undefined as Awaited<ReturnType<typeof serve>> | undefined;
  const git = (repo: string, ...args: string[]) => {
    const run = Bun.spawnSync(["git", "-C", repo, "-c", "user.name=test", "-c", "user.email=test@example.com", ...args]);
    if (run.exitCode) throw Error(run.stderr.toString());
  };
  const post = (path: string, data: unknown = {}) =>
    core!.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
  const ok = async (path: string, data?: unknown) => {
    const response = await post(path, data);
    const text = await response.text();
    expect(response.ok, `${path}: ${text}`).toBe(true);
    return text ? JSON.parse(text) : undefined;
  };
  try {
    const other = join(box.work, "..", "target-project");
    for (const repo of [box.work, other]) {
      mkdirSync(join(repo, ".quartermaster"), { recursive: true });
      git(repo, "init", "-q", "-b", "main");
      writeFileSync(join(repo, "one.txt"), "one\n");
      writeFileSync(join(repo, "two.txt"), "two\n");
      writeFileSync(join(repo, ".quartermaster", "config.json"), JSON.stringify({ checks: { list: [{ name: "fine", command: "exit 0" }] } }));
      git(repo, "add", ".");
      git(repo, "commit", "-qm", "fixture");
    }
    await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
    core = await serve(box, env);
    const create = async (cwd: string) =>
      (await ok("/api/sessions", { cwd, provider: "anthropic", model: "claude-sonnet-4-5", permissionLevel: "yolo" })).id as string;
    const target = await create(other), source = await create(box.work);
    const plan = planOf({ kind: "workers", name: "Both", goal: "Change both files", workers: [
      { brief: "JOB-ONE", access: "write", files: ["one.txt"] }, { brief: "JOB-TWO", access: "write", files: ["two.txt"] },
    ] });
    const route = `/api/sessions/${source}/delegate-to/${target}`;

    // Two sends at once: one goes.
    fake.script({ chunks: ["Working"], match: "JOB-ONE", holdLast: true }, { chunks: ["Working"], match: "JOB-TWO", holdLast: true });
    const confirmTarget = await core.json(route);
    const both = await Promise.all([post(route, { plan, confirmTarget }), post(route, { plan, confirmTarget })]);
    expect(both.map((response) => response.status).sort()).toEqual([202, 409]);
    await eventually("both workers asked", () => fake.requests.length === 2 || undefined, { timeout: 30_000 });

    // The app dies with the workers running.
    core.child.kill();
    await core.child.exited;
    fake.release();
    core = await serve(box, env);
    await ok(`/api/sessions/${source}/continue`);
    await ok(`/api/sessions/${target}/continue`);
    expect((await core.json(`/api/sessions/${source}/delegated`)).target).toEqual({ sessionId: target, root: other });
    expect((await post(route, { plan, confirmTarget: await core.json(route) })).status).toBe(409);

    // Resumed in the target.
    const edit = (job: string, file: string, word: string) => [
      { chunks: [], match: job, toolUse: { id: "r" + word, name: "read", input: { path: file } } },
      { chunks: [], match: job, toolUse: { id: "e" + word, name: "edit", input: { path: file, oldText: word, newText: word + " changed" } } },
      { chunks: ["Done."], match: job },
    ];
    fake.script(...edit("JOB-ONE", "one.txt", "one"), ...edit("JOB-TWO", "two.txt", "two"));
    const base = `/api/sessions/${target}`;
    const paused = (await core.json(base + "/run")).desktopRun;
    expect(paused).toMatchObject({ status: "paused", target: { sourceId: source, sessionId: target } });
    await ok(base + "/run", { action: "resume", id: paused.id });
    const run = await eventually("workers done", async () => {
      const state = await core!.json(base + "/run");
      return !state.busy && state.desktopRun?.status !== "running" && state.desktopRun;
    }, { timeout: 60_000 });
    expect(run.status, run.note).toBe("complete");

    // Each accepted in turn, the first committed before the second; the target's checks run after each.
    const group = `${base}/combined/${run.call}`;
    const workers = (await core.json(group)).workers as { workerId: string }[];
    expect(workers).toHaveLength(2);
    for (const { workerId } of workers) {
      const { planToken, target: shown } = await ok(group + "/accept/plan", { workerId });
      expect(shown.branch).toBe("main");
      expect(await ok(group + "/accept", { planToken, confirmTarget: target })).toMatchObject({ checks: "started" });
      await eventually("checks done", async () => !(await core!.json(base + "/run")).busy || undefined, { timeout: 30_000 });
      git(other, "commit", "-qam", "accepted");
    }
    expect(readFileSync(join(other, "one.txt"), "utf8").trim()).toBe("one changed");
    expect(readFileSync(join(other, "two.txt"), "utf8").trim()).toBe("two changed");
    expect(readFileSync(join(box.work, "one.txt"), "utf8").trim()).toBe("one");
    const events = box.records().find((record) => record.some((event) => event.type === "worker_accepted"))!;
    expect(events[0]!.sessionId ?? events.find((event) => event.type === "session_start")!.sessionId).toBe(target);
    expect(events.filter((event) => event.type === "check_run" && event.seq > events.find((e) => e.type === "worker_accepted")!.seq).length).toBeGreaterThanOrEqual(2);

    // An accepted change is undone from the target, as any other.
    const { planToken } = await ok(base + "/restore/plan", { file: "two.txt" });
    await ok(base + "/restore", { planToken });
    expect(readFileSync(join(other, "two.txt"), "utf8").trim()).toBe("two");
    expect(readFileSync(join(other, "one.txt"), "utf8").trim()).toBe("one changed");
  } finally {
    fake.release();
    await core?.stop();
    await fake.stop();
    box.cleanup();
  }
}, 180_000);
