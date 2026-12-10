import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cataloguePath, readCatalogue, writeCatalogue } from "../src/mcp/catalogue.ts";
import { McpServers, McpStartError, mcpToolName } from "../src/mcp/client.ts";
import { loadMcpConfig, projectMcpPath, userMcpPath } from "../src/mcp/config.ts";
import { networkLogPath } from "../src/network-log.ts";
import { startFixtureHttpServer } from "./fixtures/mcp/http-server.ts";

/**
 * The MCP bridge's parts (milestone five, ticket 08): the config, the
 * catalogue cache, and the client over stdio and streamable HTTP. The bridge
 * in a session is in `mcp-session.test.ts`.
 */

const FIXTURES = join(import.meta.dir, "fixtures", "mcp");
const STDIO = join(FIXTURES, "stdio-server.ts");
const BROKEN = join(FIXTURES, "broken-server.ts");

let root: string;
let work: string;
let saved: string | undefined;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "qm-mcp-"));
  work = join(root, "work");
  mkdirSync(work, { recursive: true });
  saved = process.env.QM_HOME;
  process.env.QM_HOME = join(root, "home");
});

afterEach(() => {
  if (saved === undefined) delete process.env.QM_HOME;
  else process.env.QM_HOME = saved;
  rmSync(root, { recursive: true, force: true });
});

const writeJson = (file: string, json: unknown) => {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, JSON.stringify(json));
};

// ------------------------------------------------------------------- config

test("no mcp.json anywhere: no servers, nothing to report", () => {
  expect(loadMcpConfig(work)).toEqual({ servers: [], notices: [], projectFile: false });
});

test("a project entry replaces the user's of the same name; the others are kept", () => {
  writeJson(userMcpPath(), { mcpServers: { files: { command: "files-user" }, web: { url: "https://user.example/mcp" } } });
  writeJson(projectMcpPath(work), { mcpServers: { files: { command: "files-project", args: ["--root", "."], env: { A: "1" } } } });
  const { servers, projectFile } = loadMcpConfig(work);
  expect(projectFile).toBe(true);
  expect(servers.map((s) => [s.name, s.layer])).toEqual([
    ["files", "project"],
    ["web", "user"],
  ]);
  expect(servers[0]!.transport).toEqual({ kind: "stdio", command: "files-project", args: ["--root", "."], env: { A: "1" } });
  expect(servers[1]!.transport).toEqual({ kind: "http", url: "https://user.example/mcp", headers: {} });
});

test("unknown keys are kept and reported; an entry with neither command nor url is skipped and reported", () => {
  writeJson(userMcpPath(), { mcpServers: { files: { command: "x", type: "stdio", timeout: 5 }, empty: { args: [] } }, other: true });
  const { servers, notices } = loadMcpConfig(work);
  expect(servers.map((s) => s.name)).toEqual(["files"]);
  expect(servers[0]!.entry).toEqual({ command: "x", type: "stdio", timeout: 5 });
  expect(notices).toEqual([
    `${userMcpPath()}: the key "other" is not one Quartermaster reads; it is kept.`,
    `${userMcpPath()}: the MCP server "files" has the key "timeout", which Quartermaster does not read; it is kept.`,
    `${userMcpPath()}: the MCP server "empty" has neither "command" nor "url", so it is left out.`,
  ]);
});

test("a server name that cannot name a tool or a file is left out, and said so", () => {
  writeJson(userMcpPath(), { mcpServers: { "my server": { command: "x" }, "a/b": { command: "y" } } });
  const { servers, notices } = loadMcpConfig(work);
  expect(servers).toEqual([]);
  expect(notices).toHaveLength(2);
  expect(notices[0]).toContain('"my server"');
});

test("the config hash changes with the entry and not with key order", () => {
  writeJson(userMcpPath(), { mcpServers: { a: { command: "x", args: ["1"] }, b: { args: ["1"], command: "x" }, c: { command: "x", args: ["2"] } } });
  const [a, b, c] = loadMcpConfig(work).servers;
  expect(a!.hash).toMatch(/^sha256:[0-9a-f]{64}$/);
  expect(a!.hash).toBe(b!.hash);
  expect(a!.hash).not.toBe(c!.hash);
});

test("an mcp.json that is not JSON stops the start, naming the file", () => {
  mkdirSync(join(work, ".quartermaster"), { recursive: true });
  writeFileSync(projectMcpPath(work), "{ nope");
  expect(() => loadMcpConfig(work)).toThrow(projectMcpPath(work));
});

// ---------------------------------------------------------------- catalogue

test("a catalogue is written under the home and read back; a damaged one reads as none", () => {
  expect(readCatalogue("files")).toBeUndefined();
  const catalogue = { server: "files", configHash: "sha256:abc", builtAt: "2026-12-10T00:00:00.000Z", tools: [{ name: "echo", description: "d", inputSchema: { type: "object" } }] };
  writeCatalogue(catalogue);
  expect(cataloguePath("files")).toBe(join(process.env.QM_HOME!, "mcp-catalogue", "files.json"));
  expect(readCatalogue("files")).toEqual(catalogue);
  writeFileSync(cataloguePath("files"), "{ damaged");
  expect(readCatalogue("files")).toBeUndefined();
});

// ------------------------------------------------------------------- client

test("tool names are mcp__<server>__<tool>, with characters a tool name cannot hold replaced", () => {
  expect(mcpToolName("files", "read_file")).toBe("mcp__files__read_file");
  expect(mcpToolName("files", "read.file v2")).toBe("mcp__files__read_file_v2");
});

test("a stdio server starts once on first use, lists its tools into the catalogue, answers calls, and stops", async () => {
  const log = join(root, "starts.log");
  writeJson(userMcpPath(), { mcpServers: { fx: { command: process.execPath, args: [STDIO], env: { MCP_FIXTURE_LOG: log } } } });
  const servers = new McpServers(loadMcpConfig(work).servers);
  expect(existsSync(log)).toBe(false);
  const [one, two] = await Promise.all([servers.start("fx"), servers.start("fx")]);
  expect(one).toBe(two);
  expect(one.tools.map((t) => [t.name, t.annotations?.readOnlyHint])).toEqual([
    ["echo", true],
    ["note", undefined],
  ]);
  // Starting refreshed the catalogue, with the config's hash.
  expect(readCatalogue("fx")).toMatchObject({ server: "fx", configHash: loadMcpConfig(work).servers[0]!.hash, tools: one.tools });
  const result = await one.call("echo", { text: "hi" });
  expect(result).toEqual({ content: [{ type: "text", text: "echo: hi" }], isError: false });
  await servers.stopAll();
  expect(readFileSync(log, "utf8").trim().split("\n")).toHaveLength(1);
}, 30_000);

test("a server that fails to start is an error naming the server and its stderr's last lines", async () => {
  writeJson(userMcpPath(), { mcpServers: { broken: { command: process.execPath, args: [BROKEN] } } });
  const servers = new McpServers(loadMcpConfig(work).servers);
  const error = await servers.start("broken").then(
    () => undefined,
    (e) => e,
  );
  expect(error).toBeInstanceOf(McpStartError);
  expect(error.message).toContain('The MCP server "broken" could not start');
  expect(error.message).toContain("fixture: the database is locked\nfixture: giving up");
  await servers.stopAll();
}, 30_000);

test("an HTTP server's calls go to the network log: no headers or bodies, secret query values masked", async () => {
  const http = startFixtureHttpServer();
  try {
    writeJson(userMcpPath(), { mcpServers: { web: { url: `${http.url}?api_key=sekrit&region=eu`, headers: { Authorization: "Bearer tok-123" } } } });
    const servers = new McpServers(loadMcpConfig(work).servers);
    const connection = await servers.start("web");
    expect((await connection.call("echo", { text: "over http" })).content).toEqual([{ type: "text", text: "echo: over http" }]);
    await servers.stopAll();
    // The header was sent...
    expect(http.lastHeaders?.get("authorization")).toBe("Bearer tok-123");
    // ...and never logged.
    const log = readFileSync(networkLogPath(), "utf8");
    expect(log).not.toContain("tok-123");
    expect(log).not.toContain("sekrit");
    expect(log).not.toContain("over http");
    const entries = log.trim().split("\n").map((line) => JSON.parse(line));
    expect(entries.length).toBeGreaterThanOrEqual(3);
    for (const entry of entries) {
      expect(entry).toMatchObject({ provider: "mcp:web", feature: "MCP request", url: `${http.url}?api_key=***&region=eu` });
      expect(Object.keys(entry).sort()).toEqual(expect.arrayContaining(["method", "time", "durationMs"]));
      expect(entry.headers).toBeUndefined();
      expect(entry.body).toBeUndefined();
    }
    expect(entries.filter((e) => e.method === "POST").every((e) => e.status === 200 || e.status === 202)).toBe(true);
  } finally {
    await http.stop();
  }
}, 30_000);
