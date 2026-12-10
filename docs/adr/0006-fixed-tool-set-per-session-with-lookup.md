# Tool set fixed per session, with other tools behind a lookup

Only a small core of tools has its full definition sent to the model. Every other tool, including all MCP and extension tools, is reached through one lookup tool: the model searches by description, reads the schema as a result, then calls it. The tool set is chosen when a session starts (by mode and job type) and never changes during it.

Tool definitions sit at the front of every request, so sending them all is the costliest form of waste, and changing them mid-session discards the prompt cache for the whole conversation.

## Consequences

The first use of a non-core tool costs an extra round trip. A tool used in most sessions can be promoted to the core by explicit configuration only. Enabling an MCP server or extension mid-session takes effect in the next session.

## Amendment (2026-12-09, milestone five)

The lookup is designed in ADR-0014: `tool_search` and a `use_tool` wrapper, a catalogue line in `tool_search`'s description, `tools.core` and `tools.lookup` in config, and MCP servers that start only when used.

## Amendment (2026-12-10)

A session may now switch model, thinking level or context window between turns (ADR-0018). The tool set does not change with it: the same definitions go to the new model, in its wire's format.
