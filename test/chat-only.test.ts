import { test, expect } from "bun:test";
import { join } from "node:path";
import { sandbox, serve } from "./harness.ts";
import { startFakeProvider } from "./fake-provider.ts";

test("Home has no tools, project context, commands or implicit access, including on resume", async () => {
  const box = sandbox();
  const fake = startFakeProvider();
  await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
  await Bun.write(join(box.home,"chat","AGENTS.md"), "PROJECT-SECRET");
  await Bun.write(join(box.home,"chat",".quartermaster","config.json"), "invalid");
  await Bun.write(join(box.home,"memory","test.md"), "---\ntype: user\ndescription: MEMORY-SECRET\npinned: true\n---\nMEMORY-SECRET");
  const core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  const post = (url: string, body: object = {}) => core.api(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const base = "/api/sessions";
  const request = { provider: "anthropic", model: "claude-sonnet-4-5", chatOnly: true, firstMessage: "Help me plan" };
  try {
    fake.script({ chunks: ["A plan."] }, { chunks: ["Still chatting."] });
    expect((await post(base, { ...request, cwd: box.work })).status).toBe(400);
    const result = await post(base, request);
    const data = await result.json() as any;
    expect(data).toMatchObject({session: { chatOnly: true }});
    const url = base + "/" + data.id;
    for (let turn = 1; turn <= 2; turn++) {
      for (let n = 0; n < 150 && box.records()[0]!.filter(e => e.type === "turn_usage").length < turn; n++) await Bun.sleep(20);
      expect(fake.requests).toHaveLength(turn);
      const sent = fake.requests.at(-1)!.json;
      expect(sent.tools ?? []).toEqual([]);
      expect(JSON.stringify(sent)).not.toMatch(/PROJECT-SECRET|MEMORY-SECRET/);
      expect((await core.json(url)).start.chatOnly).toBe(true);
      expect((await core.json(url + "/files")).files).toEqual([]);
      expect((await post(url + "/commands/workflow", {argument: "build"})).status).toBe(404);
      expect((await post(url + "/handoff")).status).toBe(409);
      if (turn === 1) {
        expect((await post(url + "/end")).ok).toBe(true);
        expect((await post(url + "/continue")).ok).toBe(true);
        expect((await post(url + "/messages", {text: "Keep going"})).ok).toBe(true);
      }
    }
    expect((await core.json("/api/folders/recent")).folders).toEqual([]);
  } finally { await core.stop(); await fake.stop(); box.cleanup(); }
}, 30000);
