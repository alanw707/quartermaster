import { startFakeCodex, loginToFakeCodex } from "./fake-codex.ts";
import { startFakeCopilot } from "./fake-copilot.ts";
import { rebuildRequest, sha256 } from "../src/requests.ts";
import { checkRecord } from "../src/rebuild-check.ts";
import { contextReport } from "../src/context-report.ts";
import { inspectRequest } from "../src/inspect.ts";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configHash } from "../src/mcp/config.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { startFixtureHttpServer } from "./fixtures/mcp/http-server.ts";
import { eventually, sandbox, type Sandbox } from "./harness.ts";

/**
 * The MCP bridge in a session (milestone five, ticket 08; ADR-0014): lazy
 * start, the catalogue cache, permissions, the network log, a server that
 * fails, and a schema that changed. Through `qm run` against the fake
 * provider, with the fixture servers in `fixtures/mcp/`.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
const RUN = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5", "--permissions", "ask"];
const FIXTURES = join(import.meta.dir, "fixtures", "mcp");

let fake: FakeProvider;
let box: Sandbox;
let env: Record<string, string>;
let startLog: string;
let notes: string;

beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  env = { QM_ANTHROPIC_BASE_URL: fake.url };
  startLog = join(box.home, "..", "fx-starts.log");
  notes = join(box.home, "..", "fx-notes.txt");
  await box.run(["login", "anthropic"], KEY + "\n");
});

afterEach(async () => {
  fake.release();
  await fake.stop();
  box.cleanup();
});

const stdioEntry = () => ({ command: process.execPath, args: [join(FIXTURES, "stdio-server.ts")], env: { MCP_FIXTURE_LOG: startLog, MCP_FIXTURE_NOTES: notes } });
const writeJson = (file: string, json: unknown) => {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, JSON.stringify(json));
};
const userMcp = (servers: Record<string, unknown>) => writeJson(join(box.home, "mcp.json"), { mcpServers: servers });
const starts = () => (existsSync(startLog) ? readFileSync(startLog, "utf8").trim().split("\n").filter(Boolean) : []);
const start = (events: any[]) => events.find((e) => e.type === "session_start");
const searchDescription = (index = 0) => (fake.requests[index]!.json.tools as { name: string; description: string }[]).find((t) => t.name === "tool_search")?.description;
const results = (events: any[]) => events.filter((e) => e.type === "tool_result").map((e) => e.message);

/** The fixture's catalogue as a start writes it, for a server whose entry is `entry`. */
const FIXTURE_TOOLS = [
  {
    name: "echo",
    description: "Say the text back (the fixture MCP server).",
    inputSchema: { type: "object", properties: { text: { type: "string", description: "What to say back." } }, required: ["text"] },
    annotations: { readOnlyHint: true },
  },
  { name: "note", description: "Write a note to the fixture's notes file.", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } },
];
const seedCatalogue = (server: string, entry: Record<string, unknown>, tools: unknown[] = FIXTURE_TOOLS) =>
  writeJson(join(box.home, "mcp-catalogue", `${server}.json`), { server, configHash: configHash(entry), builtAt: "2026-12-01T00:00:00.000Z", tools });

test("a session that never uses MCP never starts a server; the catalogue line says a server has no catalogue yet", async () => {
  userMcp({ fx: stdioEntry() });
  fake.script({ chunks: ["Hi."] });
  const result = await box.run(RUN, "hi\n", env);
  expect(result.code).toBe(0);
  expect(starts()).toEqual([]);
  expect(searchDescription()).toBeUndefined();
  expect(result.stderr).toContain("needs a catalogue refresh");
  const events = box.records()[0]! as any[];
  expect(start(events).extensions.map((e: any) => [e.name, e.layer])).toContainEqual(["mcp", "builtin"]);
}, 30_000);

test("without an mcp.json the bridge is not loaded: no extension listed, no lookup sent", async () => {
  fake.script({ chunks: ["Hi."] });
  const result = await box.run(RUN, "hi\n", env);
  expect(result.code).toBe(0);
  // Only the built-ins on by default: the retrospective (ticket 10) and the task list (ticket 07).
  expect(start(box.records()[0]! as any[]).extensions.map((e: any) => e.name)).toEqual(["retro", "tasks"]);
  expect(searchDescription()).toBeUndefined();
  expect(result.stderr).toContain("Extensions: retro (builtin), tasks (builtin)\n");
}, 30_000);

test("search uses a matching catalogue without starting the server", async () => {
  const entry = stdioEntry();
  seedCatalogue("fx", entry);
  userMcp({ fx: entry });
  fake.script({ chunks: [], toolUse: { id: "toolu_s1", name: "tool_search", input: { query: "echo" } } }, { chunks: ["Found."] });
  expect((await box.run(RUN, "find echo\n", env)).code).toBe(0);
  expect(starts()).toEqual([]);
  const first = box.records()[0]!;
  expect(start(first).lookup).toEqual(["mcp__fx__echo", "mcp__fx__note"]);
  expect(searchDescription()).toContain("fx (2 tools): mcp__fx__echo, mcp__fx__note");
  expect(results(first)[0].content[0].text).toContain("mcp__fx__echo (from fx)");
  const before = inspectRequest(first, 1);
  const after = inspectRequest(first, 2);
  if (!before?.verified || !after?.verified) throw new Error("fixture payload must verify");
  expect(before.parts.flatMap(p => p.breakdown ?? []).some(p => p.category === "mcp_definitions")).toBe(false);
  const sent = after.parts.flatMap(p => p.breakdown ?? []).filter(p => p.category === "mcp_definitions");
  expect(sent).toHaveLength(1);
  expect(sent[0]?.source).toBe("fx");
  expect(sent[0]?.text).toBe("mcp__fx__echo (from fx)\nSay the text back (the fixture MCP server).\nArguments (JSON schema): " + JSON.stringify(FIXTURE_TOOLS[0]!.inputSchema));
  expect(contextReport(first).turns[0]).toMatchObject({ categories: { mcp_definitions: sent[0]!.estimatedTokens } });
}, 30_000);

test("search does not activate a server with a missing or stale catalogue", async () => {
  const entry = stdioEntry();
  seedCatalogue("stale", { ...entry, args: ["something-else"] });
  seedCatalogue("ready", entry);
  userMcp({ cold: entry, stale: entry, ready: entry });
  fake.script({ chunks: [], toolUse: { id: "toolu_s1", name: "tool_search", input: { query: "note" } } }, { chunks: ["Done."] });
  const result = await box.run(RUN, "find note\n", env);
  expect(result.code).toBe(0);
  expect(result.stderr).toContain('MCP server "cold" needs a catalogue refresh');
  expect(result.stderr).toContain('MCP server "stale" needs a catalogue refresh');
  const found = results(box.records()[0]!)[0];
  expect(found).toMatchObject({ isError: false });
  expect(found.content[0].text).toContain("mcp__ready__note");
  expect(found.content[0].text).not.toMatch(/mcp__(cold|stale)__/);
  expect(starts()).toEqual([]);
  expect(JSON.parse(readFileSync(join(box.home, "mcp-catalogue", "stale.json"), "utf8")).configHash).not.toBe(configHash(entry));
}, 30_000);

test("use_tool starts the server once: both tools ask even when a server claims readOnlyHint, and the server is stopped at the end", async () => {
  const entry = stdioEntry();
  seedCatalogue("fx", entry);
  userMcp({ fx: entry });
  fake.script(
    { chunks: [], toolUse: { id: "toolu_e", name: "use_tool", input: { name: "mcp__fx__echo", arguments: { text: "hi" } } } },
    { chunks: [], toolUse: { id: "toolu_n", name: "use_tool", input: { name: "mcp__fx__note", arguments: { text: "remember" } } } },
    { chunks: ["Done."], usage: { input: 3600, output: 5 } },
  );
  const result = await box.run(RUN, "echo and note\ny\ny\n", env);
  expect(result.code).toBe(0);
  expect(result.stdout).toContain("Permission needed to call mcp__fx__note");
  expect(result.stdout).toContain("Permission needed to call mcp__fx__echo");
  const events = box.records()[0]! as any[];
  const permissions = events.filter((e) => e.type === "permission");
  expect(permissions.map((p) => [p.inner, p.how])).toEqual([
    ["mcp__fx__echo", "asked"],
    ["mcp__fx__note", "asked"],
  ]);
  expect(results(events).map((m) => [m.isError, m.content[0].text])).toEqual([
    [false, "echo: hi"],
    [false, "noted"],
  ]);
  expect(readFileSync(notes, "utf8")).toBe("remember\n");
  const context = contextReport(events).turns[0];
  if (context?.request == null) throw new Error("fixture request must verify");
  expect(context.categories.mcp_call).toBeGreaterThan(0);
  expect(context.categories.mcp_result).toBeGreaterThan(0);
  expect(context.categories.mcp_definitions).toBeUndefined();
  const started = starts();
  expect(started).toHaveLength(1);
  // Stopped when the session ended.
  const pid = Number(started[0]!.split(" ")[1]);
  const gone = () => {
    try {
      process.kill(pid, 0);
      return false;
    } catch {
      return true;
    }
  };
  await eventually("the MCP server's process to exit", gone, { timeout: 5_000, interval: 100 });
}, 30_000);

test("a recorded mask moves only the replaced MCP result into generic tool results", async () => {
  const entry = stdioEntry();
  seedCatalogue("fx", entry);
  userMcp({ fx: entry });
  writeJson(join(box.home, "config.json"), { contextCap: 1, masking: { on: true, contextShare: 0.05, keep: 1 } });
  writeJson(join(box.work, ".quartermaster", "permissions.json"), { rules: [{ tool: "mcp__fx__echo" }] });
  // Large enough to clear the 5% minimum saving on Sonnet; the newest result stays whole.
  const long = "large fixture output\n".repeat(3000).trimEnd();
  const echo = (id: string, text: string) => ({ toolUse: { id, name: "use_tool", input: { name: "mcp__fx__echo", arguments: { text } } } });
  fake.script(
    { chunks: [], ...echo("toolu_old", long) },
    { chunks: ["First."], usage: { input: 30_000, output: 5 } },
    { chunks: [], ...echo("toolu_new", "keep me") },
    { chunks: ["Done."], usage: { input: 20_000, cacheRead: 600, output: 5 } },
  );
  expect((await box.run([...RUN, "--tool-output-cap", "100000"], "echo long\necho short\n", env)).code).toBe(0);
  const events = box.records()[0]!;
  expect(events.filter(e => e.type === "context_masked").map(e => e.toolCallIds)).toEqual([["toolu_old"]]);
  expect(results(events)[0]).toMatchObject({ content: [{ type: "text", text: `echo: ${long}` }], details: { server: "fx" } });
  expect(checkRecord(events)).toEqual([]);

  const before = inspectRequest(events, 2);
  const after = inspectRequest(events, 4);
  const rebuilt = rebuildRequest(events, 4);
  if (!before?.verified || !after?.verified || !rebuilt.ok) throw new Error("fixture requests must verify");
  const wire = fake.requests[3]!;
  expect(rebuilt.bytes).toEqual(wire.bytes);
  expect(after.hash).toBe(sha256(wire.bytes));
  const content = wire.json.messages.flatMap((m: any) => m.content)
    .find((p: any) => p?.type === "tool_result" && p.tool_use_id === "toolu_old").content;
  const placeholder = typeof content === "string" ? content : content[0].text;
  expect(placeholder).toMatch(/^\[Output of .* not resent: .*\]$/);

  const original = before.parts.find(p => p.category === "tool_result")!;
  expect(original.breakdown?.[0]).toMatchObject({ category: "mcp_result", source: "fx", text: `echo: ${long}` });
  const [masked, whole] = after.parts.filter(p => p.category === "tool_result");
  expect(masked!.text).toBe(placeholder);
  expect(masked!.breakdown).toBeUndefined();
  expect(whole!.breakdown).toEqual([expect.objectContaining({ category: "mcp_result", source: "fx", text: "echo: keep me",
    estimatedTokens: whole!.estimatedTokens, cachedTokens: whole!.cachedTokens })]);

  const [first, last] = contextReport(events).turns;
  if (first?.request == null || last?.request == null) throw new Error("fixture context must be available");
  expect(first).toMatchObject({ request: 2, total: 30_000, categories: { tool_result: 0, mcp_result: original.estimatedTokens } });
  expect(last).toMatchObject({ request: 4, total: 20_600, categories: { tool_result: masked!.estimatedTokens, mcp_result: whole!.estimatedTokens } });
  expect(Object.values(last.categories).reduce((sum, n) => sum + n, 0)).toBe(after.split.total);
  expect(after.split.total).toBe(20_600);
}, 30_000);

test("an always-allow rule for an MCP tool lets its use_tool call through", async () => {
  const entry = stdioEntry();
  seedCatalogue("fx", entry);
  userMcp({ fx: entry });
  writeJson(join(box.work, ".quartermaster", "permissions.json"), { rules: [{ tool: "mcp__fx__note" }] });
  fake.script(
    { chunks: [], toolUse: { id: "toolu_n", name: "use_tool", input: { name: "mcp__fx__note", arguments: { text: "ruled" } } } },
    { chunks: ["Done."] },
  );
  const result = await box.run(RUN, "note\n", env);
  expect(result.code).toBe(0);
  expect(result.stdout).not.toContain("Permission needed");
  const permission = (box.records()[0]! as any[]).find((e) => e.type === "permission");
  expect(permission).toMatchObject({ name: "use_tool", inner: "mcp__fx__note", how: "rule", rules: [{ tool: "mcp__fx__note" }] });
  expect(readFileSync(notes, "utf8")).toBe("ruled\n");
}, 30_000);

test("an HTTP server's calls are in network.jsonl, without headers", async () => {
  const http = startFixtureHttpServer();
  try {
    const entry = { url: http.url, headers: { Authorization: "Bearer tok-http-123" } };
    seedCatalogue("web", entry);
    userMcp({ web: entry });
    fake.script(
      { chunks: [], toolUse: { id: "toolu_e", name: "use_tool", input: { name: "mcp__web__echo", arguments: { text: "via http" } } } },
      { chunks: ["Done."] },
    );
    expect((await box.run(RUN, "echo\ny\n", env)).code).toBe(0);
    expect(results(box.records()[0]! as any[])[0].content[0].text).toBe("echo: via http");
    const log = readFileSync(join(box.home, "network.jsonl"), "utf8");
    expect(log).not.toContain("tok-http-123");
    expect(log).not.toContain("via http");
    const entries = log.trim().split("\n").map((line) => JSON.parse(line)).filter((e) => e.provider === "mcp:web");
    expect(entries.length).toBeGreaterThanOrEqual(3);
    expect(entries.every((e) => e.url === http.url && e.headers === undefined)).toBe(true);
  } finally {
    await http.stop();
  }
}, 30_000);

test("a broken server gives a tool error naming it and its stderr, and the turn completes", async () => {
  const entry = { command: process.execPath, args: [join(FIXTURES, "broken-server.ts")] };
  seedCatalogue("broken", entry);
  userMcp({ broken: entry });
  fake.script(
    { chunks: [], toolUse: { id: "toolu_e", name: "use_tool", input: { name: "mcp__broken__echo", arguments: { text: "hi" } } } },
    { chunks: ["The server is broken."] },
  );
  const result = await box.run(RUN, "echo\ny\n", env);
  expect(result.code).toBe(0);
  const events = box.records()[0]! as any[];
  const [error] = results(events);
  expect(error.isError).toBe(true);
  expect(error.content[0].text).toContain('The MCP server "broken" could not start');
  expect(error.content[0].text).toContain("fixture: the database is locked");
  const inspected = inspectRequest(events, 2);
  if (!inspected?.verified) throw new Error("fixture request must verify");
  expect(inspected.parts.find(p => p.category === "tool_result")?.breakdown).toBeUndefined();
  expect(events.filter((e) => e.type === "assistant_message")).toHaveLength(2);
  expect(events.find((e) => e.type === "turn_end" || e.type === "turn_usage")).toBeDefined();
}, 30_000);

test("a call whose schema changed since the catalogue still runs, with a warning", async () => {
  const entry = stdioEntry();
  const old = structuredClone(FIXTURE_TOOLS);
  (old[0]!.inputSchema as any).properties = { text: { type: "string" }, shout: { type: "boolean" } };
  seedCatalogue("fx", entry, old);
  userMcp({ fx: entry });
  fake.script(
    { chunks: [], toolUse: { id: "toolu_e", name: "use_tool", input: { name: "mcp__fx__echo", arguments: { text: "hi" } } } },
    { chunks: ["Done."] },
  );
  const result = await box.run(RUN, "echo\ny\n", env);
  expect(result.code).toBe(0);
  const events = box.records()[0]! as any[];
  expect(results(events)[0]).toMatchObject({ isError: false, content: [{ type: "text", text: "echo: hi" }] });
  const warning = events.find((e) => e.type === "warning");
  expect(warning).toMatchObject({ kind: "extension", by: "mcp" });
  expect(warning.text).toContain("mcp__fx__echo");
  expect(warning.text).toContain("schema changed");
  expect(result.stderr).toContain("schema changed");
  // The catalogue was refreshed by the start.
  expect(JSON.parse(readFileSync(join(box.home, "mcp-catalogue", "fx.json"), "utf8")).tools).toEqual(FIXTURE_TOOLS);
}, 30_000);

test("a continued session reaches the MCP tools its first search found", async () => {
  const entry = stdioEntry();
  seedCatalogue("fx", entry);
  userMcp({ fx: entry });
  fake.script({ chunks: [], toolUse: { id: "toolu_s1", name: "tool_search", input: { query: "echo" } } }, { chunks: ["Found."] });
  expect((await box.run(RUN, "find echo\n", env)).code).toBe(0);
  const id = String(start(box.records()[0]!).sessionId);

  fake.script(
    { chunks: [], toolUse: { id: "toolu_e", name: "use_tool", input: { name: "mcp__fx__echo", arguments: { text: "again" } } } },
    { chunks: ["Done."] },
  );
  expect((await box.run(["run", "--continue", id], "echo again\ny\n", env)).code).toBe(0);
  expect(new Set(fake.requests.map((r) => JSON.stringify(r.json.tools))).size).toBe(1);
  expect(box.records()).toHaveLength(1);
  expect(results(box.records()[0]! as any[]).at(-1)).toMatchObject({ isError: false, content: [{ type: "text", text: "echo: again" }] });
}, 60_000);

test("a project mcp.json is a project file, and its entry replaces the user's", async () => {
  userMcp({ fx: { command: "does-not-exist" } });
  writeJson(join(box.work, ".quartermaster", "mcp.json"), { mcpServers: { fx: stdioEntry() } });
  fake.script({ chunks: [], toolUse: { id: "toolu_s1", name: "tool_search", input: { query: "echo" } } }, { chunks: ["Found."] });
  expect((await box.run(RUN, "find echo\n", env)).code).toBe(0);
  expect(starts()).toEqual([]);
  expect(start(box.records()[0]! as any[]).projectFiles).toContain(".quartermaster/mcp.json");
}, 30_000);


test("a resident MCP definition is separated only when it matches the recorded wire schema", async () => {
  const entry = stdioEntry();
  seedCatalogue("fx", entry);
  userMcp({ fx: entry });
  writeJson(join(box.home, "config.json"), { tools: { core: ["mcp__fx__echo"] } });
  fake.script({ chunks: ["Done."] });
  expect((await box.run(RUN, "hello\n", env)).code).toBe(0);
  expect(starts()).toEqual([]);
  const events = box.records()[0]!;
  const inspected = inspectRequest(events, 1);
  if (!inspected?.verified) throw new Error("fixture request must verify");
  const parts = inspected.parts.find(part => part.category === "tool_definitions")?.breakdown;
  const exact = fake.requests[0]!.json.tools.find((tool: any) => tool.name === "mcp__fx__echo");
  expect(exact).toBeDefined();
  const mcp = parts?.filter(p => p.category === "mcp_definitions");
  expect(mcp).toHaveLength(1);
  expect(mcp?.[0]?.source).toBe("fx");
  delete exact.cache_control;
  expect(JSON.parse(mcp![0]!.text)).toEqual(exact);
  expect(contextReport(events).turns[0]).toMatchObject({ categories: { mcp_definitions: mcp![0]!.estimatedTokens } });
}, 30_000);

for (const provider of ["codex", "copilot"] as const) {
  test(`${provider}: MCP calls and bridge results survive the provider wire, but local denial stays generic`, async () => {
    const remote = provider === "codex" ? startFakeCodex() : startFakeCopilot();
    try {
      const entry = stdioEntry();
      seedCatalogue("fx", entry);
      userMcp({ fx: entry });
      remote.chat.script(
        { chunks: [], toolUse: { id: "call_allowed", name: "use_tool", input: { name: "mcp__fx__echo", arguments: { text: "hi" } } } },
        { chunks: [], toolUse: { id: "call_denied", name: "use_tool", input: { name: "mcp__fx__note", arguments: { text: "do not write" } } } },
        { chunks: ["Done."], usage: { input: 4000, cacheRead: 600, output: 5 } },
      );
      const login = provider === "codex" ? await loginToFakeCodex(box, remote as ReturnType<typeof startFakeCodex>) : await box.run(["login", "copilot"], "", remote.env);
      expect(login.code).toBe(0);
      expect((await box.run(["run", "--provider", provider, "--model", provider === "codex" ? "gpt-5.4" : "gpt-4.1", "--permissions", "ask"], "echo and note\ny\nn\n", remote.env)).code).toBe(0);
      expect(existsSync(notes)).toBe(false);
      const events = box.records()[0]!;
      expect(results(events).map(result => result.content[0].text)).toEqual(["echo: hi", expect.stringContaining("denied by user")]);
      if (provider === "codex") {
        expect(results(events)[0].toolCallId).toStartWith("call_allowed|");
        expect(remote.chat.requests[2]!.json.input.filter((item: any) => item.type === "function_call_output").map((item: any) => item.call_id)).toEqual(["call_allowed", "call_denied"]);
      }
      const inspection = inspectRequest(events, 3);
      const rebuilt = rebuildRequest(events, 3);
      if (!inspection?.verified || !rebuilt.ok) throw new Error("fixture request must verify");
      expect(rebuilt.bytes).toEqual(remote.chat.requests[2]!.bytes);
      const calls = inspection.parts.flatMap(p => p.breakdown ?? []).filter(p => p.category === "mcp_call");
      expect(calls.map(p => p.source)).toEqual(["fx", "fx"]);
      const toolResults = inspection.parts.filter(p => p.category === "tool_result");
      expect(toolResults[0]?.breakdown?.[0]).toMatchObject({ category: "mcp_result", source: "fx", text: "echo: hi" });
      expect(toolResults[1]?.breakdown).toBeUndefined();
      const turn = contextReport(events).turns[0];
      if (turn?.request == null) throw new Error("fixture context must be available");
      expect(turn.categories.mcp_result).toBe(toolResults[0]!.estimatedTokens);
      expect(turn.categories.tool_result).toBe(toolResults[1]!.estimatedTokens);
      expect(Object.values(turn.categories).reduce((sum, n) => sum + n, 0)).toBe(inspection.split.total);
      expect(toolResults[0]!.breakdown![0]!.cachedTokens).toBe(toolResults[0]!.cachedTokens);
      const legacy = inspectRequest(events.map(e => e.type === "session_start" ? { ...e, promptProvenance: undefined } : e), 3);
      if (!legacy?.verified) throw new Error("metadata must not affect verification");
      expect(legacy.hash).toBe(inspection.hash);
      expect(legacy.cache).toEqual(inspection.cache);
      expect(legacy.parts.every(p => p.breakdown === undefined)).toBe(true);
      const noOrigin = inspectRequest(events.map(e => e.type === "tool_result"
        ? { ...e, message: { ...e.message as object, details: undefined } } : e), 3);
      if (!noOrigin?.verified) throw new Error("result details must not affect verification");
      expect(noOrigin.parts.filter(p => p.category === "tool_result").every(p => p.breakdown === undefined)).toBe(true);
    } finally {
      await remote.stop();
    }
  }, 30_000);
}
