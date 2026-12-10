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

**Status:** done

**Covers stories:** 22–25

- [x] A fixture stdio MCP server in TypeScript that logs each start to a file.
- [x] A session that never uses MCP never starts it.
- [x] `tool_search` builds the catalogue once, and a later session reuses it without starting the server.
- [x] `use_tool` on an MCP tool asks, an always-allow rule lets it through, and a `readOnlyHint` tool never asks.
- [x] A fixture HTTP server: the calls are in `network.jsonl` without headers.
- [x] A broken server gives a tool error, and the turn completes.

## Comments

**2026-12-10, ticket 08 built** (branch `claude/m5-ticket-08-mcp-d08f02`, on `milestone-5-extensible` after ticket 02).

- **New dependency.** `@modelcontextprotocol/sdk` 1.32.2, pinned exactly like the others. It brings its own dependencies (about 200 installs). `bun build --compile` still makes a working `qm.exe`.
- **Where it lives.**
  - `src/mcp/config.ts`: `loadMcpConfig(cwd)`, `userMcpPath`, `projectMcpPath`, `configHash`, `stableJson`. A project entry replaces the user's whole. A server name must be letters, digits, `_` and `-`, at most 40, since it goes into tool and file names. Unknown keys are kept in the entry, and so in its hash, and reported as notices. `type` is read as known, since other configs often carry it. An entry with neither `command` nor `url` is left out and reported. A file that is not a JSON object stops the start, naming the file, as `config.json` does.
  - `src/mcp/catalogue.ts`: `readCatalogue`, `writeCatalogue` (written to a temporary file, then renamed), `cataloguePath`, `catalogueDir`. The shape is `{ server, configHash, builtAt, tools: [{ name, description?, inputSchema, annotations? }] }`. A damaged file reads as no catalogue.
  - `src/mcp/client.ts`: `McpServers` gives one start per server per session, shared by concurrent calls. A failed start is forgotten, so the next call tries again. Every start rewrites the catalogue. `stopAll()` stops the servers, and a process `exit` hook kills any stdio server still running. `mcpToolName` replaces characters a tool name cannot hold with `_`. `McpStartError` names the server and holds the last 12 lines of its stderr.
  - `extensions/mcp/index.ts`: the bridge, the second built-in extension in `BUILTIN_EXTENSIONS`. It is on by default, and `extensions.off: ["mcp"]` turns it off.
  - **Loaded only where an `mcp.json` exists.** `BuiltinExtension` gains `wanted?(cwd)`, which `findExtensions` checks. The bridge's checks for the user's or the project's `mcp.json`. A session without MCP config runs none of its code, so `session_start.extensions` and the CLI header do not list it. Existing tests that expect `extensions: []` are unchanged.
- **Lazy start.**
  - When a server's catalogue hash matches its config, its tools are registered from the catalogue at load, behind the lookup, listed under the server's name. Nothing starts.
  - When the catalogue is missing or stale, the server is a **tool source**. The catalogue line says `<server> (tools not listed yet: a search lists them)`. The session's first `tool_search` starts it, which builds the catalogue, and its tools join the lookup for the rest of the session. They are recorded as `lookup_added { source, tools }`.
  - A late source counts as something behind the lookup, so `tool_search` and `use_tool` are sent (ADR-0014's amendment).
  - A tool's `execute` starts its server on the first call. A call whose live schema differs from the catalogue's still runs, with one `warning` per tool per session.
- **Extension API additions.** All are additive, and declared in `quartermaster-extension.d.ts` too.
  - `registerTool(tool, { source })`: the catalogue line's source. `RegisteredTool` gains `source`, which the runner's `sourceOf` now reads.
  - `registerToolSource(name, list)`: `SessionExtensions.toolSources`.
  - `registerCleanup(fn)`: `SessionExtensions.cleanup()`, called by `Session.end()` after `session_end` is written, not awaited.
  - `warn(text)`: a `warning` record `{ kind: "extension", by, text }`, also emitted as a RunnerEvent. `Warning` gains that kind. Warnings given while loading are held until the session attaches (`ExtensionWarnings`), so `mcp.json` notices are recorded right after `session_start`.
  - `useProjectFile(...parts)`: `.quartermaster/mcp.json` joins `session_start.projectFiles`.
- **Lookup.** `createLookup(hidden, descriptions, late?)` takes `LateSource`s and an `added` callback. Each source is listed once a session. A failure is noted in that search's answer ("The tools of X could not be listed: …"), and the source is not asked again. `catalogueText(hidden, late?)` adds the "not listed yet" lines.
- **Continuing.** `recordedSettings` reads the lookup as `session_start.lookup` plus every `lookup_added`. The continued session finds those tools among the bridge's catalogue-registered tools, so it reaches what its first search found.
- **Permissions.** `readOnlyHint: true` becomes `readOnly`, so the call is never asked about. A late source's read-only tools join the runner's read-only set when listed. Everything else asks, unless a rule allows it. Rules already match the inner name, so `{ "tool": "mcp__fx__note" }` works, as does an "always" answer.
- **Network log.** `networkStreamFetch` (`src/network-log.ts`) is `networkFetch` for responses that may be event streams. It returns at once and writes its line when the body ends, fails or is cancelled. Lines are `provider: "mcp:<server>"`, `feature: "MCP request"`, with the URL masked by `maskUrl`. Headers and bodies are never written. The SDK's HTTP transport gets it as its `fetch`, beneath the session routing, so an MCP call never enters a session's request log.
- **Failure.** A start that fails throws `McpStartError`, so `use_tool` answers it as a tool error, the model gets it, and the turn completes. An MCP result with `isError` becomes a tool error with the server's text.
- **Not done (as the spec says):** OAuth, MCP resources and prompts. Also not done: a Refresh-all button (ticket 11). An MCP tool's image content is passed through as an image. Other content types are passed as JSON text.
- **Edge case left.** A session whose server was a late source, and was never searched, does not gain that server's tools when continued after another session built the catalogue. Its recorded lookup does not name them (ADR-0006). A search in the continued session lists them only while the catalogue is still missing or stale.
- **Tests.**
  - `test/mcp.test.ts` (unit): config merge, unknown keys, names, the hash, the catalogue, the stdio client with its start log, a broken server's stderr, and HTTP in the network log with no header, query secret or body.
  - `test/mcp-session.test.ts` covers every checkbox, plus: a stale catalogue, the server stopped at session end, a changed schema, continuation, and a project `mcp.json` as a project file that replaces the user's entry.
  - `test/lookup.test.ts` adds the late source.
  - The fixtures are `test/fixtures/mcp/`: `stdio-server.ts` (logs each start to `MCP_FIXTURE_LOG`), `http-server.ts` (stateless, JSON responses, run in the test process), `broken-server.ts`, and the shared `tools.ts` (`echo` with `readOnlyHint`, and `note`).
- **For ticket 11 (settings tabs).**
  - **MCP tab data.** `loadMcpConfig(cwd)` gives servers, with `layer`, `file`, `transport` and `hash`, and notices. `readCatalogue(name)` gives `builtAt` (the catalogue's age), the tools, and `configHash`. Compare that with `server.hash` to show "stale".
  - **Refresh button.** `new McpServers([server]).start(name)` then `stopAll()` rebuilds one catalogue. Refresh-all is a loop over `loadMcpConfig(cwd).servers`. A failure's `McpStartError.message` is ready to show.
  - **Inspector and labels.** A `warning` with `kind: "extension"` carries `by` (here `mcp`). `exchange()` already shows it as a warning item with `warning: "extension"`. `lookup_added` is a new record event that `exchange()` ignores. Label it if the inspector should show when a server's tools joined.
  - **Prompts tab.** The `{{catalogue}}` preview should pass the late server names to `catalogueText`'s second argument.
- **Merge points.** `src/runner.ts` (the tool-set block: `late`, `lateNames`, `createLookup(..., late)`, the warnings attach, `end()`, and `recordedSettings`), `src/extensions.ts` (`ExtensionApi`, `SessionExtensions`, `noExtensions`), `src/lookup.ts`, `src/warnings.ts` (`Warning`), `extensions/index.ts` (`BuiltinExtension.wanted`), and `package.json` with `bun.lock`. Ticket 03 also edits `ExtensionApi` and `Session.end()`, but the changes sit side by side.
