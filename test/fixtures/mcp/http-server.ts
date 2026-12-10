import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { fixtureServer } from "./tools.ts";

/**
 * The fixture streamable HTTP MCP server (ticket 08), stateless: each POST
 * gets a fresh server, answered as JSON. It counts the requests it gets and
 * keeps the headers of the last, so a test can tell a header was sent though
 * the network log never holds it.
 */
export type FixtureHttpServer = { url: string; requests: number; lastHeaders: Headers | undefined; stop(): Promise<void> };

export function startFixtureHttpServer(): FixtureHttpServer {
  const state: FixtureHttpServer = {
    url: "",
    requests: 0,
    lastHeaders: undefined,
    async stop() {
      await server.stop(true);
    },
  };
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      state.requests++;
      state.lastHeaders = request.headers;
      // No standalone event stream: a stateless server says so.
      if (request.method !== "POST") return new Response(null, { status: 405 });
      const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      await fixtureServer("fixture-http").connect(transport);
      return transport.handleRequest(request);
    },
  });
  state.url = `http://127.0.0.1:${server.port}/mcp`;
  return state;
}
