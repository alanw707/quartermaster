# Tools behind a lookup, and MCP servers start when used

This refines ADR-0006.

**Sent in full in every request:**
- the built-in tools: `read`, `write`, `edit`, `shell`, `grep`, `find`, `ls`;
- the task list;
- `tool_search` and `use_tool`, when anything is behind the lookup;
- `memory_search` and `memory_get`, when the folder has memory at session start (ADR-0016).

**Behind the lookup:** every other tool, whether from an extension or an MCP server.

**How the lookup works:**
- `tool_search { query }` returns the matching tools' names, descriptions and schemas as a tool result.
- `use_tool { name, arguments }` validates the arguments and runs the named tool.
- Permissions, rules and yolo apply to the named tool, by its own name.
- `tool_search`'s description lists what is behind it, one line per MCP server or extension with a tool count. The list is fixed when the session starts.

**Config:**
- `tools.core` promotes a tool to a full definition.
- `tools.lookup` puts a built-in behind the lookup.

**MCP servers are not started with the session.**
- `tool_search` is answered from a catalogue of each server's tools, cached in `~/.quartermaster/mcp-catalogue/` and keyed by a hash of the server's config.
- Lookup never starts an MCP server. Use Settings → MCP → Refresh to build a missing or stale catalogue, then start a fresh session.
- Within a session, a server starts on its first permitted `use_tool` call and stops when the session ends. Its annotations are descriptive, not permission grants.

Any schema the model sees arrives as a recorded tool result, so the tool definitions stay byte-identical for the whole session, and the prompt cache is never disturbed by adding a tool source.

## Considered Options

- **The model calls a found tool by its real name.** Rejected: the runner would accept calls to tools absent from the definitions sent, which providers handle unevenly. The tools a request lists would no longer be the tools it could call.
- **Send every extension and MCP tool in full.** Rejected: one MCP server can carry dozens of tools, all at the front of every request.
- **Put the built-ins behind the lookup too.** Rejected as the default, kept as a setting: the seven built-in definitions are under a thousand tokens and read from the cache after the first request. Hiding them would add a round trip to every read and edit and lose the native tool calling models are trained on.
- **Start every MCP server at session start.** Rejected: every session would pay every server's start-up, though most never use MCP.

## Consequences

- **Cost of a non-core tool:** its first use costs a `tool_search` round trip.
- **A stale catalogue:** a server whose tools changed since its catalogue was cached is still called; a warning is recorded and the catalogue is refreshed. Settings has a button to refresh every catalogue.
- **Mid-session changes:** enabling an extension or MCP server mid-session still takes effect only in the next session (ADR-0006).

## Amendment (2026-12-09, ticket 02)

- **No lookup without something behind it.** `tool_search` and `use_tool` are sent only when at least one tool is behind the lookup. A session with no extension tools and no MCP servers pays nothing for a search that could find nothing. The choice is made once, when the session starts, so the definitions still never change during it.
- **The tools behind the lookup are recorded** as `session_start.lookup`, by name. A continued session rebuilds its lookup from that list, so an extension loaded after the session started is not reachable through it (ADR-0006).
