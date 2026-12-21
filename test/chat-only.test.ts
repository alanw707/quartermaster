import { test, expect } from "bun:test";
import { join } from "node:path";
import { eventually, sandbox, serve } from "./harness.ts";
import { startFakeProvider } from "./fake-provider.ts";
import { addOldChat, OLD_CHAT } from "./old-chat.ts";

test("an old chat-only session continues with no tools, project context, commands or implicit access", async () => {
  const box = sandbox();
  const fake = startFakeProvider();
  await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
  await Bun.write(join(box.home,"chat","AGENTS.md"), "PROJECT-SECRET");
  await Bun.write(join(box.home,"chat",".quartermaster","config.json"), "invalid");
  await Bun.write(join(box.home,"memory","test.md"), "---\ntype: user\ndescription: MEMORY-SECRET\npinned: true\n---\nMEMORY-SECRET");
  addOldChat(box);
  const core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  const post = (url: string, body: object = {}) => core.api(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const url = "/api/sessions/" + OLD_CHAT;
  try {
    fake.script({ chunks: ["Still chatting."] });
    expect((await post(url + "/continue")).ok).toBe(true);
    expect((await post(url + "/messages", {text: "Keep going"})).ok).toBe(true);
    await eventually("the reply", () => box.records()[0]!.filter(e => e.type === "turn_usage").length === 2);
    expect(fake.requests).toHaveLength(1);
    const sent = fake.requests[0]!.json;
    expect(sent.tools ?? []).toEqual([]);
    expect(JSON.stringify(sent)).toContain("private idea");
    expect(JSON.stringify(sent)).not.toMatch(/PROJECT-SECRET|MEMORY-SECRET/);
    expect((await core.json(url)).start.chatOnly).toBe(true);
    expect((await core.json(url + "/files")).files).toEqual([]);
    expect((await post(url + "/commands/workflow", {argument: "build"})).status).toBe(404);
    expect((await post(url + "/handoff")).status).toBe(409);
    expect((await core.json("/api/folders/recent")).folders).toEqual([]);
  } finally { await core.stop(); await fake.stop(); box.cleanup(); }
}, 30000);
