# 02: The lookup: `tool_search` and `use_tool`

**What to build:** ADR-0014.

- **The two tools.** `tool_search { query }` and `use_tool { name, arguments }` are built-in tools with prompt files `tools/tool_search.md` and `tools/use_tool.md`.
  - `tool_search` ranks tools behind the lookup by name and description and returns the top matches with their schemas, as a tool result.
  - `use_tool` validates `arguments` against the schema (a validation failure is a tool error naming the problem) and runs the tool.
- **What is sent in full:** the built-ins, `tool_search`, `use_tool`, and any tool named in `tools.core`. Everything else is behind the lookup.
  - Extension tools default to the lookup. `registerTool(..., { core: true })` is a request only; config decides, and the built-in default config promotes the built-in extensions' core tools.
  - `tools.lookup` puts a built-in behind the lookup.
- **The catalogue line.** `tool_search.md` has `{{catalogue}}`, filled at start with one line per source (`<source> (<n> tools): <first few names>`). It is fixed for the session.
- **Permissions.** Checked on the inner tool by its own name: rules, yolo, read-only and prompts. The `permission` and `tool_call` events record both `use_tool` and the inner name. The app's tool card and permission prompt show the inner tool.
- **The tool definitions** are byte-identical across every request of a session.

**Blocked by:** 01

**Status:** not started

**Covers stories:** 18–21

- [ ] A session with a fixture extension: the first request's tools are the built-ins plus `tool_search` and `use_tool`, and the catalogue line names the extension.
- [ ] `tool_search` then `use_tool` reaches the extension tool. The schema is in a recorded tool result.
- [ ] Bad arguments give a tool error, and nothing runs.
- [ ] An always-allow rule on the inner tool lets a `use_tool` call through, and a deny on the inner tool blocks it.
- [ ] `tools.core` and `tools.lookup` move a tool each way.
- [ ] The tool definitions hash the same in every request of a session.

## Comments
