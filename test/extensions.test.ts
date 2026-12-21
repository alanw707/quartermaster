import { afterEach, beforeEach, expect, test } from "bun:test";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type * as Shipped from "@quartermaster/extension";
import { loadExtensions, type ExtensionApi, type ExtensionFactory } from "../src/extensions.ts";
import { newSessionId } from "../src/record.ts";
import { loadSettings } from "../src/settings.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * Extensions (milestone five, ticket 01): loading from the user's and the
 * project's folders, replacement by name, `extensions.off`, the factory,
 * and the tools and commands an extension registers, through `qm run` and
 * `qm serve` against the fake provider.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
const RUN = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"];
const FIXTURES = join(import.meta.dir, "fixtures", "extensions");

let fake: FakeProvider;
let box: Sandbox;
let env: Record<string, string>;
let core: Served | undefined;

beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  env = { QM_ANTHROPIC_BASE_URL: fake.url };
  await box.run(["login", "anthropic"], KEY + "\n");
});

afterEach(async () => {
  fake.release();
  await core?.stop();
  core = undefined;
  await fake.stop();
  box.cleanup();
});

const userFolder = () => join(box.home, "extensions");
const projectFolder = () => join(box.work, ".quartermaster", "extensions");

/** The user's and the project's fixture extensions, copied into the sandbox. */
function install(): void {
  cpSync(join(FIXTURES, "user"), userFolder(), { recursive: true });
  cpSync(join(FIXTURES, "project"), projectFolder(), { recursive: true });
}

const sha256 = (path: string) => `sha256:${new Bun.CryptoHasher("sha256").update(readFileSync(path)).digest("hex")}`;
const start = (events: any[]) => events.find((e) => e.type === "session_start");

test("extensions load from the user's folder then the project's; a project's replaces the user's of the same name", async () => {
  install();
  fake.script({ chunks: ["Hi."] });

  const result = await box.run(RUN, "hi\n", env);
  expect(result.code).toBe(0);

  const recorded = start(box.records()[0]!);
  // After the built-ins that every session loads: the retrospective (ticket 10), then the task list (ticket 07).
  expect(recorded.extensions.slice(0, 2)).toMatchObject([{ name: "retro", layer: "builtin" }, { name: "tasks", layer: "builtin" }]);
  expect(recorded.extensions.slice(2)).toEqual([
    { name: "folder", path: join(userFolder(), "folder", "index.ts"), layer: "user", sha256: sha256(join(userFolder(), "folder", "index.ts")) },
    { name: "greet", path: join(userFolder(), "greet.ts"), layer: "user", sha256: sha256(join(userFolder(), "greet.ts")) },
    { name: "later", path: join(userFolder(), "later.js"), layer: "user", sha256: sha256(join(userFolder(), "later.js")) },
    { name: "shared", path: join(projectFolder(), "shared.ts"), layer: "project", sha256: sha256(join(projectFolder(), "shared.ts")) },
  ]);
  // A project's extension is a project file, listed beside the others.
  expect(recorded.projectFiles).toEqual([".quartermaster/extensions/shared.ts"]);
  // The header lists them.
  expect(result.stderr).toContain("Extensions: retro (builtin), tasks (builtin), folder (user), greet (user), later (user), shared (project)");

  // Their tools, the async factory's included, sit behind the lookup (ticket 02), which names each extension.
  const tools = fake.requests[0]!.json.tools.map((t: any) => t.name);
  expect(tools).toEqual(["read", "write", "edit", "shell", "grep", "find", "ls", "job", "tasks", "tool_search", "use_tool", "web_search", "delegate"]);
  expect(fake.requests[0]!.json.tools.find((t: any) => t.name === "tool_search").description).toContain("greet (1 tool): greet\nlater (1 tool): later_tool");
  expect(recorded.tools.map((t: any) => t.name)).toEqual(tools);
}, 30_000);

test("an extension tool is called by the model, runs without asking when read-only, and its result is recorded and sent", async () => {
  install();
  fake.script(
    { chunks: [], toolUse: { id: "toolu_greet_1", name: "use_tool", input: { name: "greet", arguments: { name: "Ada" } } } },
    { chunks: ["Greeted."] },
  );

  const result = await box.run(RUN, "greet Ada\n", env);
  expect(result.code).toBe(0);
  expect(fake.requests).toHaveLength(2);

  const events = box.records()[0]!;
  const permission = events.find((e) => e.type === "permission") as any;
  expect(permission).toMatchObject({ name: "use_tool", inner: "greet", decision: "allowed", how: "read_only" });
  const toolResult = events.find((e) => e.type === "tool_result") as any;
  expect(toolResult.message.content).toEqual([{ type: "text", text: "Hello, Ada! (greet v1)" }]);
  const sent = JSON.stringify(fake.requests[1]!.json.messages);
  expect(sent).toContain("Hello, Ada! (greet v1)");

  // Both requests verify against their recorded hashes.
  const id = String(start(events).sessionId);
  for (const index of [1, 2]) {
    const reprinted = await box.run(["request", id, String(index)], "", env);
    expect(reprinted.code).toBe(0);
  }
}, 30_000);

test("an extension command is run by qm run, which prints what it returns and sends nothing", async () => {
  install();
  fake.script({ chunks: ["Hi."] });

  const result = await box.run(RUN, "/hello Ada\n/shared\n/folder\nhi\n", env);
  expect(result.code).toBe(0);
  const id = String(start(box.records()[0]!).sessionId);
  expect(result.stdout).toContain(`Hello, Ada, from session ${id}.`);
  expect(result.stdout).toContain("project's shared");
  expect(result.stdout).not.toContain("user's shared");
  expect(result.stdout).toContain("from a folder");
  // Only "hi" reached the model.
  expect(fake.requests).toHaveLength(1);
  expect(box.records()[0]!.filter((e) => e.type === "user_message")).toHaveLength(1);
}, 30_000);

test("an extension command is listed and run by the composer's routes", async () => {
  install();
  core = await serve(box, env);
  const post = (path: string, body: unknown = {}) =>
    core!.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const started = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask" });
  expect(started.status).toBe(201);
  const { id } = (await started.json()) as any;
  // The session header's data names the extensions, from `session_start`.
  const { start: facts } = (await (await core.api(`/api/sessions/${id}`)).json()) as any;
  expect(facts.extensions).toEqual([
    { name: "retro", layer: "builtin" },
    { name: "tasks", layer: "builtin" },
    { name: "folder", layer: "user" },
    { name: "greet", layer: "user" },
    { name: "later", layer: "user" },
    { name: "shared", layer: "project" },
  ]);

  const { commands } = (await (await core.api(`/api/sessions/${id}/commands`)).json()) as any;
  expect(commands.map((c: any) => c.name)).toEqual(["handoff", "end", "refresh-skills", "verify", "workflow", "retro", "folder", "hello", "shared"]);
  expect(commands.find((c: any) => c.name === "hello")).toEqual({
    name: "hello",
    description: "Say hello (the greet extension)",
    argument: "<name>",
    startsTurn: false,
    whileBusy: false,
  });
  expect(commands.find((c: any) => c.name === "folder")).toMatchObject({ whileBusy: true });

  const hello = await post(`/api/sessions/${id}/commands/hello`, { argument: "Ada" });
  expect(hello.status).toBe(200);
  expect(await hello.json()).toEqual({ output: `Hello, Ada, from session ${id}.` });
  // A command that takes nothing refuses an argument, as Quartermaster's own do.
  expect((await post(`/api/sessions/${id}/commands/shared`, { argument: "x" })).status).toBe(400);
}, 30_000);

test("extensions.off leaves an extension out: not loaded, not listed, its tool and command absent", async () => {
  install();
  mkdirSync(join(box.work, ".quartermaster"), { recursive: true });
  writeFileSync(join(box.work, ".quartermaster", "config.json"), JSON.stringify({ extensions: { off: ["example", "greet"] } }));
  fake.script({ chunks: ["Hi."] });

  const result = await box.run(RUN, "/hello Ada\n", env);
  expect(result.code).toBe(0);
  const recorded = start(box.records()[0]!);
  expect(recorded.extensions.map((e: any) => e.name)).toEqual(["retro", "tasks", "folder", "later", "shared"]);
  expect(recorded.tools.map((t: any) => t.name)).not.toContain("greet");
  expect(result.stderr).not.toContain("greet");
  // `/hello` is no command now: the line goes to the model as a message.
  expect(fake.requests).toHaveLength(1);
}, 30_000);

test("the built-in example extension is off by default and listed as builtin when a config turns it on", async () => {
  fake.script({ chunks: ["Hi."] }, { chunks: ["Hi."] });
  await box.run(RUN, "hi\n", env);
  // Only the built-ins on by default: the retrospective (ticket 10) and the task list (ticket 07).
  expect(start(box.records()[0]!).extensions.map((e: any) => e.name)).toEqual(["retro", "tasks"]);

  mkdirSync(join(box.work, ".quartermaster"), { recursive: true });
  writeFileSync(join(box.work, ".quartermaster", "config.json"), JSON.stringify({ extensions: { off: [] } }));
  const result = await box.run(RUN, "/example\n", env);
  expect(result.code).toBe(0);
  // Two sessions started in the same second sort by a random suffix: find the second by what it loaded.
  const starts = box.records().map(start);
  expect(starts.map((s: any) => s.extensions.length).sort()).toEqual([2, 3]);
  const loaded = starts.find((s: any) => s.extensions.length === 3).extensions;
  // The built-ins load in their listed order: the example, the retrospective (ticket 10), the task list (ticket 07).
  expect(loaded.map((e: any) => e.name)).toEqual(["example", "retro", "tasks"]);
  const [example] = loaded;
  expect(example).toMatchObject({ name: "example", path: "builtin:example", layer: "builtin" });
  expect(example.sha256).toMatch(/^sha256:[0-9a-f]{64}$/);
  expect(result.stdout).toContain("runs claude-sonnet-4-5");
}, 30_000);

test("a factory that throws stops the session start, naming the file, and leaves no record", async () => {
  mkdirSync(userFolder(), { recursive: true });
  cpSync(join(FIXTURES, "throwing", "broken.ts"), join(userFolder(), "broken.ts"));

  const result = await box.run(RUN, "hi\n", env);
  expect(result.code).not.toBe(0);
  expect(result.stderr).toContain(join(userFolder(), "broken.ts"));
  expect(result.stderr).toContain("the broken extension refuses to load");
  expect(box.recordFiles()).toEqual([]);
  expect(fake.requests).toHaveLength(0);
}, 30_000);

test("an edited extension: a loaded session keeps the code it started with; the next imports the new file", async () => {
  const saved = process.env.QM_HOME;
  process.env.QM_HOME = box.home;
  try {
    install();
    const file = join(userFolder(), "greet.ts");
    const load = async () => {
      const settings = loadSettings(box.work);
      return loadExtensions({ cwd: box.work, settings, model: "m", sessionId: newSessionId() });
    };
    const greetOf = async (loaded: Awaited<ReturnType<typeof load>>) => {
      const tool = loaded.tools.find((t) => t.name === "greet")!;
      const result = await tool.execute("call", { name: "Ada" });
      return (result.content[0] as { text: string }).text;
    };

    const first = await load();
    writeFileSync(file, readFileSync(file, "utf8").replace("greet v1", "greet v2"));
    const second = await load();

    expect(await greetOf(first)).toBe("Hello, Ada! (greet v1)");
    expect(await greetOf(second)).toBe("Hello, Ada! (greet v2)");
    const hashOf = (loaded: Awaited<ReturnType<typeof load>>) => loaded.sources.find((s) => s.name === "greet")!.sha256;
    expect(hashOf(second)).not.toBe(hashOf(first));
    expect(hashOf(second)).toBe(sha256(file));
  } finally {
    if (saved === undefined) delete process.env.QM_HOME;
    else process.env.QM_HOME = saved;
  }
});

// The types shipped beside qm.exe (extensions/quartermaster-extension.d.ts) describe the real API: an
// extension written against them is a factory Quartermaster can call. Checked by `bun run typecheck`.
const _shippedFactoriesRun: (factory: Shipped.ExtensionFactory) => ExtensionFactory = (factory) => factory;
const _shippedApiIsTheApi: (api: ExtensionApi) => Shipped.ExtensionApi = (api) => api;

test("registration is closed once the session has started", async () => {
  const saved = process.env.QM_HOME;
  process.env.QM_HOME = box.home;
  try {
    let api: any;
    const loaded = await loadExtensions({
      cwd: box.work,
      settings: loadSettings(box.work),
      model: "m",
      sessionId: newSessionId(),
      builtins: [{ name: "keeper", factory: (qm) => void (api = qm) }],
    });
    loaded.close();
    expect(() => api.registerCommand("late", { description: "too late", run: () => {} })).toThrow(/after the session started/);
  } finally {
    if (saved === undefined) delete process.env.QM_HOME;
    else process.env.QM_HOME = saved;
  }
});
