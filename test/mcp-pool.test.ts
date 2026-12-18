import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { McpServers, sharedMcpServers } from "../src/mcp/client.ts";
import { loadMcpConfig, userMcpPath } from "../src/mcp/config.ts";
import { eventually } from "./harness.ts";

/**
 * MCP servers shared per process (arch review #27): every `McpServers` made for the same folder
 * holds the same running server for the same name and config (a chief and its in-process workers),
 * counted by holder; the last to let go stops it, and one that exited is started again on next use.
 */

const STDIO = join(import.meta.dir, "fixtures", "mcp", "stdio-server.ts");

let root: string;
let work: string;
let log: string;
let saved: string | undefined;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "qm-mcp-pool-"));
  work = join(root, "work");
  mkdirSync(work, { recursive: true });
  saved = process.env.QM_HOME;
  process.env.QM_HOME = join(root, "home");
  log = join(root, "starts.log");
  mkdirSync(join(userMcpPath(), ".."), { recursive: true });
  writeFileSync(userMcpPath(), JSON.stringify({ mcpServers: { fx: { command: process.execPath, args: [STDIO], env: { MCP_FIXTURE_LOG: log } } } }));
});

afterEach(() => {
  if (saved === undefined) delete process.env.QM_HOME;
  else process.env.QM_HOME = saved;
  rmSync(root, { recursive: true, force: true });
});

const starts = () => readFileSync(log, "utf8").trim().split("\n");

test("sessions in one folder share one server, counted by holder; the last to let go stops it", async () => {
  const chief = new McpServers(loadMcpConfig(work).servers, { cwd: work });
  const worker = new McpServers(loadMcpConfig(work).servers, { cwd: work });
  const [one, two] = await Promise.all([chief.start("fx"), worker.start("fx")]);
  expect(two).toBe(one);
  expect(starts()).toHaveLength(1);
  expect(sharedMcpServers()).toEqual({ fx: 2 });

  // The worker ends: the chief's server runs on.
  await worker.stopAll();
  expect(sharedMcpServers()).toEqual({ fx: 1 });
  expect((await chief.start("fx")).call).toBe(one.call);
  expect((await one.call("echo", { text: "still here" })).content).toEqual([{ type: "text", text: "echo: still here" }]);

  await chief.stopAll();
  expect(sharedMcpServers()).toEqual({});
  // A later session in the folder starts it afresh.
  const later = new McpServers(loadMcpConfig(work).servers, { cwd: work });
  await later.start("fx");
  expect(starts()).toHaveLength(2);
  await later.stopAll();
}, 30_000);

test("another folder, or no folder, has servers of its own", async () => {
  const other = join(root, "other");
  mkdirSync(other);
  const here = new McpServers(loadMcpConfig(work).servers, { cwd: work });
  const there = new McpServers(loadMcpConfig(other).servers, { cwd: other });
  const own = new McpServers(loadMcpConfig(work).servers);
  try {
    const [a, b, c] = await Promise.all([here.start("fx"), there.start("fx"), own.start("fx")]);
    expect(new Set([a, b, c]).size).toBe(3);
    expect(starts()).toHaveLength(3);
    expect(sharedMcpServers()).toEqual({ fx: 3 });
  } finally {
    await Promise.all([here.stopAll(), there.stopAll(), own.stopAll()]);
  }
  expect(sharedMcpServers()).toEqual({});
}, 30_000);

test("a shared server that exits is started again by whichever session uses it next, the holds carried over", async () => {
  const chief = new McpServers(loadMcpConfig(work).servers, { cwd: work });
  const worker = new McpServers(loadMcpConfig(work).servers, { cwd: work });
  try {
    const first = await chief.start("fx");
    expect(await worker.start("fx")).toBe(first);
    const pid = Number(starts()[0]!.split(" ")[1]);
    process.kill(pid);
    // The pool forgets the server once its connection closes.
    await eventually("the exited server to leave the pool", () => !("fx" in sharedMcpServers()), { timeout: 10_000, interval: 50 });

    const again = await worker.start("fx");
    expect(again).not.toBe(first);
    expect(starts()).toHaveLength(2);
    expect((await again.call("echo", { text: "restarted" })).content).toEqual([{ type: "text", text: "echo: restarted" }]);
    // The chief joins the restarted server rather than starting a third.
    expect(await chief.start("fx")).toBe(again);
    expect(starts()).toHaveLength(2);
    expect(sharedMcpServers()).toEqual({ fx: 2 });
  } finally {
    await Promise.all([chief.stopAll(), worker.stopAll()]);
  }
  expect(sharedMcpServers()).toEqual({});
}, 30_000);
