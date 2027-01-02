import { test, expect } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sandbox, serve, eventually } from "./harness.ts";
import { startFakeProvider } from "./fake-provider.ts";

test("Command center asks once per setup command even in yolo, then switches to isolated workers", async () => {
  const box = sandbox(), fake = startFakeProvider();
  await box.run(["login","anthropic"], "sk-ant-test-0000-not-a-real-key\n");
  const core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url, QM_SUGGESTIONS: "0" });
  const post = (path: string, data: object) => core.api("/api/sessions" + path, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data),
  });
  try {
    const source = join(box.home, "local origin");
    mkdirSync(source, { recursive: true });
    const git = (...args: string[]) => expect(Bun.spawnSync(["git", "-C", source, ...args]).exitCode).toBe(0);
    git("init");
    writeFileSync(join(source, "seed.txt"), "seed");
    git("add", "seed.txt");
    git("-c", "user.name=Fixture", "-c", "user.email=test@example.org", "commit", "-m", "seed");
    const start = async () => (await (await post("", { cwd: box.work, provider: "anthropic", model: "claude-sonnet-4-5", permissionLevel: "yolo", mode: "lead" })).json() as { id: string }).id;
    const id = await start();
    const tools = (session: string) => JSON.stringify(box.records().find(events => events[0]?.sessionId === session)![0]!.tools);
    expect(tools(id)).toContain('"name":"shell"');
    const path = join(source, "seed.txt");
    const outside = (id: string, name: string, path: string) => ({ chunks: [], toolUse: { id, name, input: { path } } });
    const shell = (id: string, command: string) => ({ chunks: [], toolUse: { id, name: "shell", input: { command } } });
    fake.script(
      outside("directory", "ls", source),
      outside("readfile", "read", path),
      outside("again", "read", path),
      shell("first", "git init"),
      shell("clone", "git clone --local -- '" + source.replaceAll("'", "''") + "' ."),
      shell("late", "git init late"),
      { chunks: [], toolUse: { id: "assign", name: "delegate", input: { jobs: [{ agent: "bot-implementer", brief: "Create feature.txt", access: "write" }] } } },
      { chunks: [], toolUse: { id: "edit", name: "write", input: { path: "feature.txt", content: "ready" } } },
      { chunks: ["Changes ready."] }, { chunks: ["Done."] },
    );
    await post("/" + id + "/messages", { text: "Set up and implement." });
    const answer = (call: string, answer: string) => eventually(call, async () =>
      (await post("/" + id + "/permissions/" + call, { answer })).ok, { timeout: 10000 });
    await answer("directory", "allow");
    await answer("readfile", "allow");
    await answer("again", "deny");
    await answer("first", "deny");
    const results = box.records()[0]!.filter(e => e.type === "tool_result").map(e => JSON.stringify(e.message));
    expect(results[0]).toContain("seed.txt");
    expect(results[1]).toContain('"text":"seed');
    expect(results[2]).toContain("denied");
    expect(existsSync(join(box.work, ".git"))).toBe(false);
    await answer("clone", "allow");
    await eventually("cloned", () => existsSync(join(box.work, "seed.txt")), { timeout: 12000 });
    await eventually("isolated worker", () => box.records().some(events =>
      (events[0]?.agent as {name?:string} | undefined)?.name === "bot-implementer" &&
      events.some(event => event.type === "tool_result" && (event.message as {details?:{created?:boolean}})?.details?.created === true)), { timeout: 15000 });
    expect(existsSync(join(box.work, "late"))).toBe(false);
    expect(existsSync(join(box.work, "feature.txt"))).toBe(false);
    expect(tools(await start())).not.toContain('"name":"shell"');
  } finally { await core.stop(); await fake.stop(); box.cleanup(); }
}, 55000);
