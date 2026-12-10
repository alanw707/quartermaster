import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { networkStreamFetch } from "../network-log.ts";
import pkg from "../../package.json";
import { writeCatalogue, type CatalogueTool } from "./catalogue.ts";
import type { McpServer } from "./config.ts";

/**
 * The MCP client (milestone five, ticket 08), on the official TypeScript SDK,
 * over stdio and streamable HTTP. `McpServers` starts a session's servers
 * lazily (ADR-0014): one start per server, shared by every call that waits
 * for it, and each start rewrites the server's catalogue. `stopAll` stops
 * them when the session ends.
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

/** The servers a session may start, started at most once each. */
export class McpServers {
  private readonly byName: Map<string, McpServer>;
  private readonly started = new Map<string, Promise<McpConnection>>();
  private readonly running: Running[] = [];
  private stopped = false;
  /**
   * A process that exits without ending its session (`process.exit` after a
   * second Ctrl+C) leaves no stdio server behind: each is killed on exit.
   */
  private readonly killOnExit = () => {
    for (const running of this.running) {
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

  constructor(servers: readonly McpServer[]) {
    this.byName = new Map(servers.map((server) => [server.name, server]));
  }

  /** Whether a server of this name is configured. */
  has(name: string): boolean {
    return this.byName.has(name);
  }

  /** Whether the server has been started (or is starting) in this session. */
  isStarted(name: string): boolean {
    return this.started.has(name);
  }

  /**
   * The started server, starting it first if no call has. A start that fails
   * is forgotten, so a later call tries again. Throws `McpStartError`.
   */
  start(name: string): Promise<McpConnection> {
    const server = this.byName.get(name);
    if (!server) return Promise.reject(new McpStartError(`There is no MCP server named "${name}" in mcp.json.`));
    if (this.stopped) return Promise.reject(new McpStartError(`The MCP server "${name}" was not started: the session has ended.`));
    let starting = this.started.get(name);
    if (!starting) {
      starting = this.connect(server);
      this.started.set(name, starting);
      starting.catch(() => this.started.delete(name));
    }
    return starting;
  }

  /** Stop every server this session started. */
  async stopAll(): Promise<void> {
    this.stopped = true;
    process.off("exit", this.killOnExit);
    const running = this.running.splice(0);
    await Promise.all(running.map((r) => r.close().catch(() => {})));
  }

  private async connect(server: McpServer): Promise<McpConnection> {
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
    process.off("exit", this.killOnExit);
    process.on("exit", this.killOnExit);
    this.running.push(running);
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
      this.running.splice(this.running.indexOf(running), 1);
      await client.close().catch(() => {});
      // Give the last of stderr a moment to arrive: a process that exits writes it just before.
      await new Promise((resolve) => setTimeout(resolve, 100));
      const tail = stderr.trimEnd().split(/\r?\n/).slice(-STDERR_LINES).join("\n");
      const why = error instanceof Error ? error.message : String(error);
      throw new McpStartError(
        `The MCP server "${server.name}" could not start: ${why}.` + (tail ? ` The last of its stderr:\n${tail}` : " It wrote nothing to stderr."),
      );
    }
    if (this.stopped) {
      await running.close().catch(() => {});
      throw new McpStartError(`The MCP server "${server.name}" was stopped: the session has ended.`);
    }
    // Starting refreshes the catalogue (ADR-0014).
    writeCatalogue({ server: server.name, configHash: server.hash, builtAt: new Date().toISOString(), tools });
    return {
      tools,
      async call(tool, args, signal) {
        const result = await client.callTool({ name: tool, arguments: args }, undefined, signal ? { signal } : undefined);
        return { content: toContent((result.content as unknown[] | undefined) ?? []), isError: result.isError === true };
      },
    };
  }
}
