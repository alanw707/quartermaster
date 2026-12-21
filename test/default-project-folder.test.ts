import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sandbox, serve, eventually, type Sandbox, type Served } from "./harness.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";

/** The folder a session works in when no project is chosen (src/project-home.ts): full tools, made at the first start. */
let box: Sandbox;
let fake: FakeProvider;
let core: Served;

beforeEach(async () => {
  box = sandbox();
  fake = startFakeProvider();
  await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
});
afterEach(async () => { await core.stop(); await fake.stop(); box.cleanup(); });

const post = (path: string, body: object) =>
  core.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const start = (cwd: string) => post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd, permissionLevel: "ask" });
const workIn = (cwd: string) => core.json(`/api/work-in?cwd=${encodeURIComponent(cwd)}`);

test("the default folder is made at the first start, and its session has the full tools", async () => {
  expect((await core.json("/api/start-defaults")).projectFolder).toBe(box.projects);
  expect(await workIn(box.projects)).toMatchObject({ exists: true, creates: true, git: null });
  expect(existsSync(box.projects)).toBe(false);

  const response = await start(box.projects);
  expect(response.status).toBe(201);
  const { id } = await response.json() as any;
  expect(existsSync(box.projects)).toBe(true);
  expect((await workIn(box.projects)).creates).toBeUndefined();
  fake.script({ chunks: ["Hello."] });
  expect((await post(`/api/sessions/${id}/messages`, { text: "Hi" })).ok).toBe(true);
  await eventually("a request", () => fake.requests.length === 1);
  const tools = fake.requests[0]!.json.tools.map((t: any) => t.name);
  for (const name of ["read", "write", "edit", "shell"]) expect(tools).toContain(name);
  await eventually("the turn", () => box.records()[0]!.some(e => e.type === "turn_usage"));
  expect(box.records()[0]![0]).toMatchObject({ cwd: box.projects, permissionLevel: "ask" });
});

test("a start that is refused does not make the default folder", async () => {
  const refused = [
    { provider: "openai-codex", model: "gpt-5", cwd: box.projects, permissionLevel: "ask" },
    { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.projects, permissionLevel: "ask", workIn: "elsewhere" },
  ];
  for (const body of refused) {
    const response = await post("/api/sessions", body);
    expect(response.ok).toBe(false);
    expect(existsSync(box.projects)).toBe(false);
  }
});

test("only the default folder is made: another missing folder is refused, and a chat-only start is no longer taken", async () => {
  const missing = join(box.work, "typo");
  expect((await workIn(missing)).exists).toBe(false);
  expect((await start(missing)).status).toBe(400);
  expect(existsSync(missing)).toBe(false);
  expect((await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", chatOnly: true, firstMessage: "Hi" })).status).toBe(400);
  expect(box.records()).toHaveLength(0);
});

test("projectFolder moves it, takes only a full path, and a project cannot set it", async () => {
  const chosen = join(box.work, "mine", "projects");
  expect((await post("/api/config", { key: "projectFolder", layer: "user", value: "relative/path" })).status).toBe(400);
  expect((await post("/api/config", { key: "projectFolder", layer: "project", cwd: box.work, value: chosen })).status).toBe(400);
  expect((await post("/api/config", { key: "projectFolder", layer: "user", value: chosen })).status).toBe(200);
  mkdirSync(join(box.work, ".quartermaster"), { recursive: true });
  writeFileSync(join(box.work, ".quartermaster", "config.json"), JSON.stringify({ projectFolder: box.work }));
  expect((await core.json(`/api/start-defaults?cwd=${encodeURIComponent(box.work)}`)).projectFolder).toBe(chosen);
  expect((await start(chosen)).status).toBe(201);
  expect(existsSync(chosen)).toBe(true);
  expect(existsSync(box.projects)).toBe(false);
});
