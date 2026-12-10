import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { appendFileSync } from "node:fs";

/**
 * The fixture MCP servers' tools (milestone five, ticket 08), shared by the
 * stdio and HTTP fixtures:
 *
 *   - `echo { text }`, read-only (`readOnlyHint`): answers its text;
 *   - `note { text }`, not read-only: appends the text to `MCP_FIXTURE_NOTES`.
 *
 * `MCP_FIXTURE_VARIANT=2` gives `echo` another schema (an optional `loud`),
 * for a call whose schema changed since its catalogue.
 */
export function fixtureServer(name: string): Server {
  const server = new Server({ name, version: "1.0.0" }, { capabilities: { tools: {} } });
  const variant = process.env.MCP_FIXTURE_VARIANT === "2";
  const echoProperties: Record<string, unknown> = { text: { type: "string", description: "What to say back." } };
  if (variant) echoProperties.loud = { type: "boolean" };
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: "echo",
        description: "Say the text back (the fixture MCP server).",
        inputSchema: { type: "object", properties: echoProperties, required: ["text"] },
        annotations: { readOnlyHint: true },
      },
      {
        name: "note",
        description: "Write a note to the fixture's notes file.",
        inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
      },
    ],
  }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const args = (request.params.arguments ?? {}) as { text?: string; loud?: boolean };
    if (request.params.name === "echo") {
      const text = args.loud ? String(args.text).toUpperCase() : String(args.text);
      return { content: [{ type: "text", text: `echo: ${text}` }] };
    }
    if (request.params.name === "note") {
      if (process.env.MCP_FIXTURE_NOTES) appendFileSync(process.env.MCP_FIXTURE_NOTES, `${args.text}\n`);
      return { content: [{ type: "text", text: "noted" }] };
    }
    return { content: [{ type: "text", text: `no tool ${request.params.name}` }], isError: true };
  });
  return server;
}
