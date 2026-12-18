/**
 * The MCP bridge (milestone five, ticket 08; ADR-0014), a built-in extension
 * written against the same API as the developer's own.
 *
 * At load it reads `mcp.json` (user, then project) and each server's cached
 * catalogue, and starts nothing:
 *
 *   - a server whose catalogue was built for its config as it is now has its
 *     tools registered from the catalogue, behind the lookup, listed under the
 *     server's name as `mcp__<server>__<tool>`;
 *   - a server with no matching catalogue is unavailable until the developer
 *     refreshes it in Settings. Model discovery never activates a server.
 *
 * A tool's `execute` starts its server on the first call (`McpServers`, one
 * start per server, shared by the sessions of this process in the same folder). A call whose schema changed since the
 * catalogue still runs, with a warning; the start has refreshed the catalogue.
 * A server that cannot start answers a tool error naming it and its stderr's
 * last lines, and the session goes on. Every server started is stopped when
 * the session ends.
 */
import type { ExtensionApi, ExtensionTool } from "../../src/extensions.ts";
import { readCatalogue, type CatalogueTool } from "../../src/mcp/catalogue.ts";
import { McpServers, mcpToolName } from "../../src/mcp/client.ts";
import { loadMcpConfig, stableJson } from "../../src/mcp/config.ts";
import { loadSettings } from "../../src/settings.ts";

/** A tool name is at most 64 characters (`extensions.ts` `registerTool`). */
const MAX_TOOL_NAME = 64;

export default function mcp(qm: ExtensionApi): void {
  const config = loadMcpConfig(qm.session.folder);
  if (config.projectFile) qm.useProjectFile("mcp.json");
  for (const notice of config.notices) qm.warn(notice);
  // A server `mcp.off` names is left out (ticket 11): none of its tools, nothing started.
  const off = loadSettings(qm.session.folder).settings.mcp.off;
  const on = config.servers.filter((server) => !off.includes(server.name));
  if (on.length === 0) return;

  // Shared with the other sessions in this folder that use the same servers (a chief and its workers).
  const servers = new McpServers(on, { cwd: qm.session.folder });
  qm.registerCleanup(() => servers.stopAll());
  // Each tool's schema change is warned about once a session.
  const warned = new Set<string>();

  /** The tools a server's catalogue lists, as tools for the lookup; one whose name is too long is left out, and said so. */
  const toolsOf = (server: string, listed: readonly CatalogueTool[]): ExtensionTool[] =>
    listed.flatMap((entry) => {
      const name = mcpToolName(server, entry.name);
      if (name.length > MAX_TOOL_NAME) {
        qm.warn(`The MCP tool "${entry.name}" of the server "${server}" is left out: its name, ${name}, is longer than ${MAX_TOOL_NAME} characters.`);
        return [];
      }
      return [toolFor(server, name, entry)];
    });

  const toolFor = (server: string, name: string, entry: CatalogueTool): ExtensionTool => ({
    name,
    label: `${entry.name} (${server})`,
    description: entry.description ?? "",
    parameters: entry.inputSchema as ExtensionTool["parameters"],
    // Server annotations describe behavior; they are not permission grants.
    readOnly: false,
    async execute(_toolCallId, args, signal) {
      // Starting may fail: the error names the server and its stderr, and becomes the tool's error.
      const connection = await servers.start(server);
      const live = connection.tools.find((tool) => tool.name === entry.name);
      if (!live) throw new Error(`The MCP server "${server}" no longer has the tool "${entry.name}". Search again with tool_search.`);
      if (stableJson(live.inputSchema) !== stableJson(entry.inputSchema) && !warned.has(name)) {
        warned.add(name);
        qm.warn(`The MCP tool ${name}'s schema changed since its catalogue was built; the call runs, and the catalogue is refreshed.`);
      }
      const result = await connection.call(entry.name, (args ?? {}) as Record<string, unknown>, signal);
      if (result.isError) {
        const text = result.content.map((part) => (part.type === "text" ? part.text : `[${part.type}]`)).join("\n");
        throw new Error(text || `The MCP tool ${name} failed.`);
      }
      return { content: result.content, details: { server } };
    },
  });

  for (const server of on) {
    const catalogue = readCatalogue(server.name);
    if (catalogue && catalogue.configHash === server.hash) {
      for (const tool of toolsOf(server.name, catalogue.tools)) qm.registerTool(tool, { source: server.name });
    } else {
      qm.warn(`MCP server "${server.name}" needs a catalogue refresh in Settings → MCP. Refresh it, then start a new session to use its tools.`);
    }
  }
}
