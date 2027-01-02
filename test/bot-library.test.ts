import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, expect } from "bun:test";
import { sandbox, serve, eventually } from "./harness.ts";
import { startFakeProvider } from "./fake-provider.ts";
import type { Library } from "../src/bot-names.ts";

test("a saved persona survives a restart, routes as a bounded worker and can opt out", async () => {
  const box = sandbox(), fake = startFakeProvider();
  const open = () => serve(box, { QM_ANTHROPIC_BASE_URL: fake.url, QM_SUGGESTIONS: "0" });
  await box.run(["login","anthropic"], "sk-ant-test-0000-not-a-real-key\n");
  let core = await open();
  const post = (path: string, data: object) => core.api("/api/" + path, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data),
  });
  const start = (bot: string) => post("sessions", { cwd: box.work, provider: "anthropic", model: "claude-sonnet-4-5", permissionLevel: "yolo", bot });
  const record = (id: string) => box.records().find(events => events[0]?.sessionId === id)![0]!;
  try {
    const initial = await (await core.api("/api/bots")).json() as Library;
    for (const id of ["implementer","researcher","release-manager"] as const) expect(initial.bots.map(b => b.id)).toContain(id);
    const create = { revision: 0, action: "save", label: "A11y coach", description: "Check keyboard navigation and tab order in the application including sidebar focus recovery", persona: "UNIQUE_FOCUS_INSTRUCTION", specialist: "explorer", automatic: true };
    expect((await post("bots", { ...create, specialist: "shell" })).status).toBe(400);
    expect((await post("bots", { ...create, label: "sCriBe" })).status).toBe(400);
    expect((await start("custom-abc123456789")).status).toBe(400);
    const saved = await (await post("bots", create)).json() as Library;
    const custom = saved.bots.at(-1)!;
    expect(custom.label).toBe("A11y coach");
    expect((await post("bots", create)).status).toBe(409);
    await core.stop();
    core = await open();
    const { id: solo } = await (await start(custom.id)).json() as { id: string };
    expect(record(solo).systemPrompt).toContain(create.persona);
    expect(JSON.stringify(record(solo).tools)).not.toContain("bot-implementer");
    const { id } = await (await start("quartermaster")).json() as { id: string };
    const tools = JSON.stringify(record(id).tools);
    for (const route of ["implementer","researcher","release-manager",custom.id]) expect(tools).toContain("bot-" + route);
    expect(tools).toContain(create.description);
    expect(tools).not.toContain(create.persona);
    expect(record(id).systemPrompt).toContain("Automatically delegate");
    fake.script(
      { chunks: [], toolUse: { id: "assign", name: "delegate", input: { jobs: [{ agent: "bot-" + custom.id, brief: "Check the keyboard order", access: "read" }] } } },
      { chunks: ["Keyboard report ready."] }, { chunks: ["Review complete."] },
    );
    await post("sessions/" + id + "/messages", { text: "Review tab order." });
    await eventually("the custom worker receives its own instructions", () => box.records().some(events => (events[0]?.agent as {name?:string} | undefined)?.name === "bot-" + custom.id), { timeout: 12000 });
    const worker = box.records().find(events => (events[0]?.agent as {name?:string} | undefined)?.name === "bot-" + custom.id)![0]!;
    expect(worker.systemPrompt).toContain(create.persona);
    const offered = (worker.tools as {name:string}[]).map((tool: {name:string}) => tool.name);
    for (const name of ["delegate", "write", "edit", "windows_desktop"]) expect(offered).not.toContain(name);
    await eventually("worker report reaches the lead", () => fake.requests.length >= 3);
    expect(JSON.stringify(fake.requests.at(-1))).toContain("Keyboard report ready.");
    expect((await post("bots", { ...create, id: custom.id, revision: 1, automatic: false })).status).toBe(200);
    const { id: next } = await (await start("quartermaster")).json() as { id: string };
    expect(JSON.stringify(record(next).tools)).not.toContain("bot-" + custom.id);
    const original = initial.bots.find(b => b.id === "implementer")!;
    const changed = { ...original, persona: "Build something carefully.", specialist: "shell", revision: 2, action: "save" };
    const updated = await (await post("bots", changed)).json() as Library;
    expect(updated.bots.find(b => b.id === original.id)?.specialist).toBe("developer");
    const { id: edited } = await (await start(original.id)).json() as { id: string };
    expect(record(edited).systemPrompt).toContain(changed.persona);
    const reset = await (await post("bots", { id: original.id, action: "reset", revision: 3 })).json() as Library;
    expect(reset.bots.find(b => b.id === original.id)).toEqual(original);
  } finally { await core.stop(); await fake.stop(); box.cleanup(); }
}, 45000);

test("a resumed lead never substitutes a changed worker behind a recorded bot route", async () => {
  const box = sandbox(), fake = startFakeProvider();
  try {
    await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
    const env = { QM_ANTHROPIC_BASE_URL: fake.url };
    const bot = { id: "custom-111122223333", label: "Audit", description: "Review focus", automatic: true };
    const install = (revision: number, specialist: string, persona: string) => writeFileSync(join(box.home, "bots.json"),
      JSON.stringify({ revision, entries: [{ ...bot, specialist, persona }] }));
    install(1, "explorer", "OLD_PRIVATE_PERSONA");
    fake.script({ chunks: ["Ready."] });
    const args = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5", "--bot", "quartermaster"];
    expect((await box.run(args, "Ready?\n", env)).code).toBe(0);
    const first = box.records()[0]![0]!;
    expect(JSON.stringify(first.tools)).toContain("bot-" + bot.id);
    expect(JSON.stringify(first)).not.toContain("OLD_PRIVATE_PERSONA");
    install(2, "developer", "CHANGED_PRIVATE_PERSONA");
    fake.script({ chunks: [], toolUse: { id: "attempt", name: "delegate", input: { jobs: [
      { agent: "bot-" + bot.id, brief: "Review focus", access: "read" },
    ] } } }, { chunks: ["Stopped."] });
    expect((await box.run(["run", "--continue", String(first.sessionId)], "Audit\n", env)).code).toBe(0);
    expect(box.records()).toHaveLength(1);
    expect(JSON.stringify(fake.requests)).not.toContain("CHANGED_PRIVATE_PERSONA");
  } finally { await fake.stop(); box.cleanup(); }
}, 30000);
