import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { networkStreamFetch } from "../network-log.ts";
import pkg from "../../package.json";
import { writeCatalogue, type CatalogueTool } from "./catalogue.ts";
import type { McpServer } from "./config.ts";
import { resolve } from "node:path";

/**
 * The MCP client (milestone five, ticket 08), on the official TypeScript SDK,
 * over stdio and streamable HTTP. `McpServers` starts a session's servers
 * lazily (ADR-0014): one start per server, shared by every call that waits
 * for it, and each start rewrites the server's catalogue. `stopAll` lets go
 * of them when the session ends.
 *
 * A session's servers are shared in this process (arch review #27): every
 * `McpServers` made for the same folder holds the same running server for the
 * same name and config (a chief and its in-process workers in one folder, the
 * sessions of `qm serve`), counted by holder. The first start launches it, the
 * last `stopAll` stops it, and one that exited or dropped its connection is
 * started afresh by whichever session uses it next. An `McpServers` made with
 * no folder (a catalogue refresh) starts servers of its own.
 *
 * An HTTP server is reached through the network log's `networkStreamFetch`:
 * one line per HTTP request, with no headers or bodies and secret query
 * values masked. A stdio server's stderr is kept, its last lines naming why
 * it failed in the tool error a failed start gives.
 */

/** What the model's tool result is made of: text, or an image. */
export type McpContent = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

/** A started server. */
export type McpConnection = {
  /** The tools it offers now, as `tools/list` said. */
  tools: CatalogueTool[];
  call(tool: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<{ content: McpContent[]; isError: boolean }>;
};

/** A server that could not start; the message names it and ends with its stderr's last lines. */
export class McpStartError extends Error {}

/** A tool name has letters, digits, `_` and `-`; any other character of an MCP tool's name becomes `_`. */
export function mcpToolName(server: string, tool: string): string {
  return `mcp__${server}__${tool.replace(/[^A-Za-z0-9_-]/g, "_")}`;
}

/** How much of a server's stderr is kept, and how many of its last lines a start error shows. */
const STDERR_KEPT = 4000;
const STDERR_LINES = 12;
/** How long a server has to start and list its tools. */
const START_TIMEOUT_MS = 30_000;

/** MCP content as a tool result holds it: text and images as they are, anything else as its JSON. */
function toContent(content: unknown[]): McpContent[] {
  return content.map((part) => {
    const p = part as { type?: string; text?: unknown; data?: unknown; mimeType?: unknown };
    if (p.type === "text" && typeof p.text === "string") return { type: "text", text: p.text };
    if (p.type === "image" && typeof p.data === "string" && typeof p.mimeType === "string") return { type: "image", data: p.data, mimeType: p.mimeType };
    return { type: "text", text: JSON.stringify(part) };
  });
}

/** A started server: its client, and its process for a stdio server. */
type Running = { client: Client; close(): Promise<void>; pid(): number | null };

/** A started server as the pool holds it: its connection, and whether it is still connected. */
type Started = { connection: McpConnection; running: Running; alive: boolean };

/** A hold on a started server, and the way to let go of it. */
type Lease = { started: Started; release(): Promise<void> };

/** The servers running in this process, by folder, name and config, with how many `McpServers` hold each. */
const pool = new Map<string, { started: Promise<Started>; holders: number }>();

/** Every stdio server this process runs, killed if the process exits without stopping them. */
const processes = new Set<Running>();
/**
 * A process that exits without ending its sessions (`process.exit` after a
 * second Ctrl+C) leaves no stdio server behind: each is killed on exit.
 */
const killOnExit = () => {
  for (const running of processes) {
    const pid = running.pid();
    if (pid) {
      try {
        process.kill(pid);
      } catch {
        // Already gone.
      }
    }
  }
};

/** A key comparing two spellings of a folder as the file system does. */
const folderKey = (cwd: string) => (process.platform === "win32" ? resolve(cwd).toLowerCase() : resolve(cwd));

/** How many `McpServers` hold each server running in this process, by server name; for tests and diagnostics. */
export function sharedMcpServers(): Record<string, number> {
  const held: Record<string, number> = {};
  for (const [key, entry] of pool) {
    const name = key.split("\0")[1]!;
    held[name] = (held[name] ?? 0) + entry.holders;
  }
  return held;
}

/**
 * A hold on the server `key` names, starting it if none runs: the first lease starts it, the last release
 * stops it. One that disconnected since is started again for this lease, while the leases on it let go.
 */
async function leaseServer(key: string, server: McpServer): Promise<Lease> {
  for (let attempt = 0; ; attempt++) {
    let entry = pool.get(key);
    if (!entry) {
      const fresh = { started: startServer(server, () => {
        if (pool.get(key) === fresh) pool.delete(key);
      }), holders: 0 };
      fresh.started.catch(() => {
        if (pool.get(key) === fresh) pool.delete(key);
      });
      pool.set(key, (entry = fresh));
    }
    const held = entry;
    held.holders++;
    let started: Started;
    try {
      started = await held.started;
    } catch (error) {
      held.holders--;
      throw error;
    }
    if (!started.alive && attempt === 0) {
      // Gone since: the next attempt starts another, and this hold is let go of at once.
      if (pool.get(key) === held) pool.delete(key);
      if (--held.holders === 0) await stopServer(started);
      continue;
    }
    let released = false;
    return {
      started,
      release: async () => {
        if (released) return;
        released = true;
        if (--held.holders > 0) return;
        if (pool.get(key) === held) pool.delete(key);
        await stopServer(started);
      },
    };
  }
}

async function stopServer(started: Started): Promise<void> {
  processes.delete(started.running);
  if (processes.size === 0) process.off("exit", killOnExit);
  await started.running.close().catch(() => {});
}

/** Start a server and list its tools; `gone` is told once if its connection closes. Throws `McpStartError`. */
async function startServer(server: McpServer, gone: () => void): Promise<Started> {
  let stderr = "";
  let transport: Transport;
  let pid = (): number | null => null;
  const { transport: how } = server;
  if (how.kind === "stdio") {
    const stdio = new StdioClientTransport({ command: how.command, args: how.args, env: how.env, stderr: "pipe" });
    stdio.stderr?.on("data", (chunk: Buffer | string) => {
      stderr = (stderr + chunk.toString()).slice(-STDERR_KEPT);
    });
    transport = stdio;
    pid = () => stdio.pid;
  } else {
    const call = { provider: `mcp:${server.name}`, feature: "MCP request" };
    transport = new StreamableHTTPClientTransport(new URL(how.url), {
      requestInit: { headers: how.headers },
      fetch: (input, init) => networkStreamFetch(call, input, init),
    });
  }
  const client = new Client({ name: "quartermaster", version: pkg.version });
  const running: Running = { client, close: () => client.close(), pid: () => pid() };
  processes.add(running);
  process.off("exit", killOnExit);
  process.on("exit", killOnExit);
  let tools: CatalogueTool[];
  try {
    await client.connect(transport, { timeout: START_TIMEOUT_MS });
    // `tools/list` may come in pages.
    const listed: Awaited<ReturnType<Client["listTools"]>>["tools"] = [];
    let cursor: string | undefined;
    do {
      const page = await client.listTools(cursor ? { cursor } : undefined, { timeout: START_TIMEOUT_MS });
      listed.push(...page.tools);
      cursor = page.nextCursor;
    } while (cursor);
    tools = listed.map((tool) => ({
      name: tool.name,
      ...(tool.description !== undefined ? { description: tool.description } : {}),
      inputSchema: tool.inputSchema as Record<string, unknown>,
      ...(tool.annotations ? { annotations: tool.annotations } : {}),
    }));
  } catch (error) {
    processes.delete(running);
    if (processes.size === 0) process.off("exit", killOnExit);
    await client.close().catch(() => {});
    // Give the last of stderr a moment to arrive: a process that exits writes it just before.
    await new Promise((resolve) => setTimeout(resolve, 100));
    const tail = stderr.trimEnd().split(/\r?\n/).slice(-STDERR_LINES).join("\n");
    const why = error instanceof Error ? error.message : String(error);
    throw new McpStartError(
      `The MCP server "${server.name}" could not start: ${why}.` + (tail ? ` The last of its stderr:\n${tail}` : " It wrote nothing to stderr."),
    );
  }
  // Starting refreshes the catalogue (ADR-0014).
  writeCatalogue({ server: server.name, configHash: server.hash, builtAt: new Date().toISOString(), tools });
  const started: Started = {
    running,
    alive: true,
    connection: {
      tools,
      async call(tool, args, signal) {
        const result = await client.callTool({ name: tool, arguments: args }, undefined, signal ? { signal } : undefined);
        return { content: toContent((result.content as unknown[] | undefined) ?? []), isError: result.isError === true };
      },
    },
  };
  // A server that exits, or whose connection drops, is started again on its next use (`leaseServer`).
  client.onclose = () => {
    if (!started.alive) return;
    started.alive = false;
    processes.delete(running);
    gone();
  };
  return started;
}

/** The servers a session may start, started at most once each, and shared with the other sessions in its folder. */
export class McpServers {
  private readonly byName: Map<string, McpServer>;
  private readonly leases = new Map<string, Promise<Lease>>();
  private stopped = false;
  /** Shared by folder, or this instance's own when it has no folder. */
  private readonly scope: string;

  /** `cwd`: the session's folder, whose `McpServers` share their running servers; without it, servers are this instance's own. */
  constructor(servers: readonly McpServer[], options: { cwd?: string } = {}) {
    this.byName = new Map(servers.map((server) => [server.name, server]));
    this.scope = options.cwd !== undefined ? folderKey(options.cwd) : `own:${crypto.randomUUID()}`;
  }

  /** Whether a server of this name is configured. */
  has(name: string): boolean {
    return this.byName.has(name);
  }

  /** Whether the server has been started (or is starting) in this session. */
  isStarted(name: string): boolean {
    return this.leases.has(name);
  }

  /**
   * The started server, starting it first if no call has (or joining the one another session in this
   * folder started). A start that fails is forgotten, so a later call tries again; a server that has
   * exited since is started again. Throws `McpStartError`.
   */
  async start(name: string): Promise<McpConnection> {
    const server = this.byName.get(name);
    if (!server) throw new McpStartError(`There is no MCP server named "${name}" in mcp.json.`);
    for (let attempt = 0; ; attempt++) {
      if (this.stopped) throw new McpStartError(`The MCP server "${name}" was not started: the session has ended.`);
      let leasing = this.leases.get(name);
      if (!leasing) {
        const fresh = leaseServer([this.scope, name, server.hash].join("\0"), server);
        fresh.catch(() => {
          if (this.leases.get(name) === fresh) this.leases.delete(name);
        });
        this.leases.set(name, (leasing = fresh));
      }
      const lease = await leasing;
      if (this.stopped) throw new McpStartError(`The MCP server "${name}" was stopped: the session has ended.`);
      if (lease.started.alive || attempt > 0) return lease.started.connection;
      // It exited since: this session lets go of it and starts (or joins) a fresh one.
      if (this.leases.get(name) === leasing) this.leases.delete(name);
      await lease.release();
    }
  }

  /** Let go of every server this session started: each stops once no other session holds it. */
  async stopAll(): Promise<void> {
    this.stopped = true;
    const leases = [...this.leases.values()];
    this.leases.clear();
    await Promise.all(leases.map((leasing) => leasing.then((lease) => lease.release(), () => {})));
  }
}
