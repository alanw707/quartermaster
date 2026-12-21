import { afterEach, beforeEach, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { exchange } from "../src/exchange.ts";
import { shownCall } from "../ui/format.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, type Sandbox } from "./harness.ts";

/**
 * The lookup in a session (milestone five, ticket 02; ADR-0014): what is sent
 * in full, `tool_search` then `use_tool` reaching an extension's tool,
 * permissions on the inner tool, `tools.core` and `tools.lookup`, and tool
 * definitions that stay the same in every request. Through `qm run` against
 * the fake provider.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
const RUN = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5", "--permissions", "ask"];
const FIXTURES = join(import.meta.dir, "fixtures", "extensions");
// The built-ins sent in full: ticket 09 added the two memory tools.
const BUILTINS = ["read", "write", "edit", "shell", "grep", "find", "ls", "job"];

let fake: FakeProvider;
let box: Sandbox;
let env: Record<string, string>;

beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  env = { QM_ANTHROPIC_BASE_URL: fake.url };
  await box.run(["login", "anthropic"], KEY + "\n");
  // Two user extensions: `greet` (read-only) and `stamps` (asked about).
  const folder = join(box.home, "extensions");
  mkdirSync(folder, { recursive: true });
  cpSync(join(FIXTURES, "user", "greet.ts"), join(folder, "greet.ts"));
  cpSync(join(FIXTURES, "lookup", "stamps.ts"), join(folder, "stamps.ts"));
});

afterEach(async () => {
  fake.release();
  await fake.stop();
  box.cleanup();
});

const start = (events: any[]) => events.find((e) => e.type === "session_start");
const sentTools = (index: number) => fake.requests[index]!.json.tools as { name: string; description: string; input_schema: unknown }[];
const projectFile = (name: string, json: unknown) => {
  mkdirSync(join(box.work, ".quartermaster"), { recursive: true });
  writeFileSync(join(box.work, ".quartermaster", name), JSON.stringify(json));
};

test("the first request sends the built-ins, tool_search and use_tool; the catalogue line names each extension", async () => {
  fake.script({ chunks: ["Hi."] });
  const result = await box.run(RUN, "hi\n", env);
  expect(result.code).toBe(0);

  const tools = sentTools(0);
  expect(tools.map((t) => t.name)).toEqual([...BUILTINS, "tasks", "tool_search", "use_tool", "web_search", "delegate"]);
  const search = tools.find((t) => t.name === "tool_search")!;
  expect(search.description).toContain("greet (1 tool): greet\nstamps (1 tool): stamp");
  expect(search.description).not.toContain("{{catalogue}}");
  expect(start(box.records()[0]!).tools.map((t: any) => t.name)).toEqual(tools.map((t) => t.name));
}, 30_000);

test("tool_search then use_tool reaches an extension tool; the schema is in a recorded tool result; the definitions never change", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "toolu_s1", name: "tool_search", input: { query: "greet someone" } } },
    { chunks: [], toolUse: { id: "toolu_u1", name: "use_tool", input: { name: "greet", arguments: { name: "Ada" } } } },
    { chunks: ["Greeted."] },
  );
  const result = await box.run(RUN, "greet Ada\n", env);
  expect(result.code).toBe(0);
  expect(fake.requests).toHaveLength(3);

  const events = box.records()[0]! as any[];
  const results = events.filter((e) => e.type === "tool_result");
  const found = results[0].message.content[0].text as string;
  expect(found).toContain("greet (from greet)");
  expect(found).toContain('"properties":{"name":{"type":"string","description":"Who to greet."}}');
  expect(results[1].message.content[0].text).toBe("Hello, Ada! (greet v1)");
  // The command line shows the call as the tool it calls.
  expect(result.stdout).toContain('[greet via use_tool] {"name":"Ada"}');
  // The record's exchange (the app's cards) names the inner tool on the call, its permission and its result.
  const items = exchange(events).filter((item: any) => item.toolCallId === "toolu_u1");
  expect(items.map((item: any) => [item.kind, item.name, item.inner])).toEqual([
    ["tool_call", "use_tool", "greet"],
    ["permission", "use_tool", "greet"],
    ["tool_result", "use_tool", "greet"],
  ]);

  // The call and its permission name both use_tool and the tool it called.
  expect(events.find((e) => e.type === "tool_call" && e.toolCallId === "toolu_u1")).toMatchObject({ name: "use_tool", inner: "greet" });
  expect(events.find((e) => e.type === "permission" && e.toolCallId === "toolu_u1")).toMatchObject({
    name: "use_tool",
    inner: "greet",
    decision: "allowed",
    how: "read_only",
  });

  // The tool definitions are the same bytes in every request.
  const hashes = fake.requests.map((r) => new Bun.CryptoHasher("sha256").update(JSON.stringify(r.json.tools)).digest("hex"));
  expect(new Set(hashes).size).toBe(1);
  // And every request verifies against its recorded hash.
  const id = String(start(events).sessionId);
  for (const index of [1, 2, 3]) expect((await box.run(["request", id, String(index)], "", env)).code).toBe(0);
}, 30_000);

test("use_tool with bad arguments or an unknown name is a tool error, and nothing runs", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "toolu_bad", name: "use_tool", input: { name: "stamp", arguments: { path: { not: "a path" } } } } },
    { chunks: [], toolUse: { id: "toolu_none", name: "use_tool", input: { name: "nothing_here", arguments: {} } } },
    { chunks: ["Gave up."] },
  );
  const result = await box.run(RUN, "stamp it\n", env);
  expect(result.code).toBe(0);

  const events = box.records()[0]! as any[];
  const results = events.filter((e) => e.type === "tool_result");
  expect(results.map((r) => r.message.isError)).toEqual([true, true]);
  expect(results[0].message.content[0].text).toContain('Validation failed for tool "stamp"');
  expect(results[1].message.content[0].text).toContain('There is no tool named "nothing_here"');
  // Refused before anyone was asked: no permission was recorded, and the file was never written.
  expect(events.filter((e) => e.type === "permission")).toEqual([]);
  expect(result.stdout).not.toContain("Permission needed");
}, 30_000);

test("an always-allow rule on the inner tool lets a use_tool call through", async () => {
  projectFile("permissions.json", { rules: [{ tool: "stamp" }] });
  fake.script(
    { chunks: [], toolUse: { id: "toolu_u1", name: "use_tool", input: { name: "stamp", arguments: { path: "a.txt" } } } },
    { chunks: ["Stamped."] },
  );
  const result = await box.run(RUN, "stamp a.txt\n", env);
  expect(result.code).toBe(0);
  expect(existsSync(join(box.work, "a.txt"))).toBe(true);
  const permission = (box.records()[0]! as any[]).find((e) => e.type === "permission");
  expect(permission).toMatchObject({ name: "use_tool", inner: "stamp", decision: "allowed", how: "rule", rules: [{ tool: "stamp" }] });
}, 30_000);

test("the inner tool is asked about by its own name, and a no blocks it", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "toolu_u1", name: "use_tool", input: { name: "stamp", arguments: { path: "b.txt" } } } },
    { chunks: ["Not stamped."] },
  );
  const result = await box.run(RUN, "stamp b.txt\nn\n", env);
  expect(result.code).toBe(0);
  expect(result.stdout).toContain("Permission needed to call stamp:");
  expect(existsSync(join(box.work, "b.txt"))).toBe(false);
  const events = box.records()[0]! as any[];
  expect(events.find((e) => e.type === "permission")).toMatchObject({ name: "use_tool", inner: "stamp", decision: "denied", by: "user" });
  const denied = events.find((e) => e.type === "tool_result").message;
  expect(denied.isError).toBe(true);
  expect(denied.content[0].text).toContain("The stamp call was denied");
}, 30_000);

test("tools.core sends an extension tool in full; tools.lookup puts a built-in behind the lookup", async () => {
  projectFile("config.json", { tools: { core: ["greet"], lookup: ["ls"] } });
  fake.script(
    { chunks: [], toolUse: { id: "toolu_u1", name: "use_tool", input: { name: "ls", arguments: {} } } },
    { chunks: ["Listed."] },
  );
  const result = await box.run(RUN, "list\n", env);
  expect(result.code).toBe(0);

  const tools = sentTools(0);
  expect(tools.map((t) => t.name)).toEqual(["read", "write", "edit", "shell", "grep", "find", "job", "greet", "tool_search", "use_tool", "web_search", "delegate"]);
  const search = tools.find((t) => t.name === "tool_search")!.description;
  expect(search).toContain("stamps (1 tool): stamp\nbuilt-in (1 tool): ls");
  expect(search).not.toContain("greet (1 tool)");
  // The built-in behind the lookup still runs, read-only as ever.
  const events = box.records()[0]! as any[];
  expect(events.find((e) => e.type === "permission")).toMatchObject({ name: "use_tool", inner: "ls", how: "read_only" });
  expect(events.find((e) => e.type === "tool_result").message.isError).toBe(false);
}, 30_000);

test("with nothing behind the lookup, tool_search and use_tool are not sent", async () => {
  projectFile("config.json", { extensions: { off: ["example", "greet", "stamps"] } });
  fake.script({ chunks: ["Hi."] });
  expect((await box.run(RUN, "hi\n", env)).code).toBe(0);
  expect(sentTools(0).map((t) => t.name)).toEqual([...BUILTINS, "tasks", "web_search", "delegate"]);
}, 30_000);

test("a continued session sends its recorded definitions and its use_tool still reaches the tools behind the lookup", async () => {
  projectFile("config.json", { tools: { lookup: ["ls"] } });
  fake.script({ chunks: ["Hi."] });
  expect((await box.run(RUN, "hi\n", env)).code).toBe(0);
  const id = String(start(box.records()[0]!).sessionId);
  expect(start(box.records()[0]!).lookup).toEqual(["greet", "stamp", "ls"]);
  // An extension loaded after the session started is not behind its lookup when it continues (ADR-0006).
  writeFileSync(
    join(box.home, "extensions", "late.ts"),
    `export default (qm: any) => qm.registerTool({ name: "late", label: "Late", description: "Too late.", parameters: qm.Type.Object({}), readOnly: true, execute: async () => ({ content: [{ type: "text", text: "late ran" }], details: {} }) });`,
  );

  fake.script(
    { chunks: [], toolUse: { id: "toolu_late", name: "use_tool", input: { name: "late", arguments: {} } } },
    { chunks: [], toolUse: { id: "toolu_g", name: "use_tool", input: { name: "greet", arguments: { name: "Bo" } } } },
    { chunks: [], toolUse: { id: "toolu_l", name: "use_tool", input: { name: "ls", arguments: {} } } },
    { chunks: ["Done."] },
  );
  expect((await box.run(["run", "--continue", id], "greet Bo, then list\n", env)).code).toBe(0);
  // Every request, before and after the break, sends the same tool definitions.
  expect(new Set(fake.requests.map((r) => JSON.stringify(r.json.tools))).size).toBe(1);
  const results = (box.records()[0]! as any[]).filter((e) => e.type === "tool_result").map((e) => e.message);
  expect(results.map((m) => m.isError)).toEqual([true, false, false]);
  expect(results[0].content[0].text).toContain('There is no tool named "late"');
  expect(results[1].content[0].text).toBe("Hello, Bo! (greet v1)");
}, 30_000);

test("the app's card shows a use_tool call as the tool it calls, with that tool's arguments", () => {
  expect(shownCall({ name: "use_tool", inner: "greet", arguments: { name: "greet", arguments: { name: "Ada" } } })).toEqual({ name: "greet", args: { name: "Ada" } });
  expect(shownCall({ name: "read", arguments: { path: "a" } })).toEqual({ name: "read", args: { path: "a" } });
});

test("an always answer on a use_tool call saves a rule for the inner tool", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "toolu_u1", name: "use_tool", input: { name: "stamp", arguments: { path: "c.txt" } } } },
    { chunks: ["Stamped."] },
  );
  expect((await box.run(RUN, "stamp c.txt\na\n", env)).code).toBe(0);
  expect(existsSync(join(box.work, "c.txt"))).toBe(true);
  const permission = (box.records()[0]! as any[]).find((e) => e.type === "permission");
  expect(permission).toMatchObject({ name: "use_tool", inner: "stamp", decision: "allowed", saved: { tool: "stamp" } });
}, 30_000);

test("a shell behind the lookup is asked about as shell", async () => {
  projectFile("config.json", { tools: { lookup: ["shell"] } });
  fake.script(
    { chunks: [], toolUse: { id: "toolu_u1", name: "use_tool", input: { name: "shell", arguments: { command: "echo hi" } } } },
    { chunks: ["Not run."] },
  );
  const result = await box.run(RUN, "say hi\nn\n", env);
  expect(result.code).toBe(0);
  expect(sentTools(0).map((t) => t.name)).not.toContain("shell");
  expect(result.stdout).toContain("Permission needed to run a command:");
  expect(box.records()[0]!.find((e: any) => e.type === "permission")).toMatchObject({ name: "use_tool", inner: "shell", decision: "denied" });
}, 30_000);

test("a result only inherits the first preceding call's inner name", () => {
  const result = { type: "tool_result", message: { toolCallId: "id", toolName: "use_tool", content: [] } };
  const call = { type: "tool_call", toolCallId: "id", name: "use_tool", inner: "read" };
  const events = [result, call, { ...call, inner: "edit" }, result].map((item, seq) =>
    ({ ...item, seq, time: "2026-12-12T00:00:00Z" }));
  const items = exchange(events);
  expect(items[0]).not.toHaveProperty("inner");
  expect(items[3]).toMatchObject({ kind: "tool_result", inner: "read" });
});
