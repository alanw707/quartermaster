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

**Status:** done

**Covers stories:** 18–21

- [x] A session with a fixture extension: the first request's tools are the built-ins plus `tool_search` and `use_tool`, and the catalogue line names the extension.
- [x] `tool_search` then `use_tool` reaches the extension tool. The schema is in a recorded tool result.
- [x] Bad arguments give a tool error, and nothing runs.
- [x] An always-allow rule on the inner tool lets a `use_tool` call through, and a deny on the inner tool blocks it.
- [x] `tools.core` and `tools.lookup` move a tool each way.
- [x] The tool definitions hash the same in every request of a session.

## Comments

**2026-12-09, ticket 02 built** (branch `claude/m5-ticket-02-lookup-2033c6`).

- **Where it lives.** `src/lookup.ts`: `catalogueText`, `searchTools`, `splitTools` (what is sent and what is hidden, by `tools.core` and `tools.lookup`), `createLookup` (the two tools and `inner(args)`), `TOOL_SEARCH`, `USE_TOOL`, `BUILTIN_SOURCE`. Prompt files `prompts/tools/tool_search.md` (with `{{catalogue}}`) and `prompts/tools/use_tool.md`. `TOOL_PLACEHOLDERS` gains `catalogue`; `sessionPrompts` takes `catalogue`.
- **What is sent.** In order: the built-ins `tools.lookup` leaves in full, the extension tools `tools.core` names, then `tool_search` and `use_tool`. With nothing behind the lookup the two are not sent (recorded as an amendment to ADR-0014). The catalogue lists extensions in load order, then `built-in` for demoted built-ins.
- **Config.** `tools.core` and `tools.lookup` are string lists in `Settings.tools` beside the on/off flags; the default is `[]` for both. Tickets 07 and 09 add their built-in extensions' core tool names to the default `tools.core`.
- **Permissions.** `checkPermission` decides a `use_tool` call as `lookup.inner(args)`: rules, yolo, read-only, prompts and "always" all see the inner name and arguments. A bad name or bad arguments throws there, so the loop answers a tool error and nothing is asked or run, as with a top-level call. `tool_search` is read-only (`permissions.ts`). The record's `tool_call` and `permission`, and the runner events `tool_call`, `permission_asked`, `permission_prefix_asked`, `permission_decided` and `tool_result`, carry `inner`; `permission_asked.arguments` are the inner tool's.
- **App and CLI.** `shownCall` (`ui/format.ts`) shows a `use_tool` call as its inner tool in the tool card, the prompt and the record view; `exchange()` items carry `inner`. `qm run` prints `[greet via use_tool] {...}`.
- **Continuing.** `session_start.lookup` records the hidden tools by name, in catalogue order. A continued session sends its recorded definitions byte for byte and rebuilds the lookup from that list only, so an extension loaded since is not reachable, and a built-in turned off then stays out. A `shell` behind the lookup still gets the Git Bash check.
- **Tests.** `test/lookup.test.ts` (unit) and `test/lookup-session.test.ts` (every checkbox, the CLI line, continuation, an "always" answer through `use_tool`, and `shell` behind the lookup). `test/extensions.test.ts` now reaches `greet` through `use_tool`.
- **For ticket 08 (MCP).** Hand `createLookup` `HiddenTool`s whose source is the server name, built from the cached catalogue; `use_tool`'s `execute` is where a server would start on first use. `inner()` validates against the catalogue's schema.
- **For ticket 11.** The Prompts tab's preview (`prompt-preview.ts`) does not fill `{{catalogue}}` yet.
