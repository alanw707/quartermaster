# 08: The MCP bridge

**What to build:** the second built-in extension, ADR-0014's lazy start.

- **Config.** `~/.quartermaster/mcp.json` and `.quartermaster/mcp.json` with `{ "mcpServers": { <name>: { command, args?, env? } | { url, headers? } } }`. A project entry replaces the user's of the same name. Unknown keys are kept and reported. A project `mcp.json` is a project file.
- **Client.** The official MCP TypeScript SDK, over stdio and streamable HTTP.
- **Catalogue.** `~/.quartermaster/mcp-catalogue/<server>.json`, holding each tool's name, description, input schema and annotations, plus the config hash. It feeds `tool_search` and the catalogue line.
- **Lazy start.**
  - A server starts on its first `use_tool` call, or on `tool_search` when its catalogue is missing or its config hash changed. Starting refreshes the catalogue.
  - Servers are stopped at session end.
  - A call whose schema changed since the catalogue still runs, with a `warning`.
- **Tools.** Named `mcp__<server>__<tool>`. `readOnlyHint` counts as read-only; everything else asks unless a rule allows it.
- **Network log.** HTTP transports use the network-log `fetch` wrapper. Headers and bodies are never written; query secrets are masked.
- **Failure.** A server that fails to start gives a tool error naming the server and its stderr tail, and the session goes on.

**Blocked by:** 02

**Status:** not started

**Covers stories:** 22–25

- [ ] A fixture stdio MCP server in TypeScript that logs each start to a file.
- [ ] A session that never uses MCP never starts it.
- [ ] `tool_search` builds the catalogue once, and a later session reuses it without starting the server.
- [ ] `use_tool` on an MCP tool asks, an always-allow rule lets it through, and a `readOnlyHint` tool never asks.
- [ ] A fixture HTTP server: the calls are in `network.jsonl` without headers.
- [ ] A broken server gives a tool error, and the turn completes.

## Comments
