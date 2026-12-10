import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { appendFileSync } from "node:fs";
import { fixtureServer } from "./tools.ts";

/**
 * The fixture stdio MCP server (ticket 08). Each start appends a line to the
 * file `MCP_FIXTURE_LOG` names, so a test can count how often a session started it.
 */
if (process.env.MCP_FIXTURE_LOG) appendFileSync(process.env.MCP_FIXTURE_LOG, `start ${process.pid}\n`);
await fixtureServer("fixture-stdio").connect(new StdioServerTransport());
