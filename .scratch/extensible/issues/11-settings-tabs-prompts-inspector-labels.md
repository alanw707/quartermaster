# 11: Settings tabs, the Prompts tab, Inspector and Exchange labels

**What to build:**

- **Settings tabs**, each item with its source (built-in, user or project) and an on/off switch that writes `extensions.off`, `skills.off` or `mcp.off` in the user's or the project's config:
  - **Extensions:** each one's tools (with core or lookup, and a switch writing `tools.core`) and commands;
  - **Skills:** name, description, path, command-only;
  - **MCP:** servers, transport, catalogue age and tool count, and a Refresh button that starts each server once to rebuild its catalogue;
  - **Memory:** list by type and layer, search, open, edit, pin and unpin, supersede, delete (to the bin folder `memory/.deleted/`, never hard-deleted).
- **The Prompts tab** adds `{{skills}}`, `{{memory}}` and `tool_search`'s catalogue line, each labelled with its sources.
- **The Inspector** labels each message part by source: the developer, an extension, a skill, a memory recall, a Handoff or Quartermaster. It also shows `typed` against sent, and `changedBy` on tool results.
- **The Exchange** does the same in its rows.

**Blocked by:** 01, 06, 08, 09

**Status:** done

**Covers stories:** 2, 49–51

- [x] Each tab writes the same files that hand-editing does, and shows sources.
- [x] Memory edits update the index.
- [x] The Prompts tab equals the next session's first request, byte for byte (the existing test extended).
- [x] Playwright for each tab and for the labels.

## Comments

- **Done (2026-12-10)**, on branch `claude/m5-ticket-11-settings-fc8547`. Built test-first.
- **New settings.** `skills.off` and `mcp.off` (lists of names, `[]` by default, replaced whole like `extensions.off`).
  - `discoverSkills(cwd, off)` leaves an off skill out, so it is neither a command nor in `{{skills}}`.
  - The MCP bridge reads `mcp.off` through `loadSettings(folder)` and leaves an off server out: no tools, no start.
- **The switches** go through one route, `POST /api/settings/list { key, name, included, layer, cwd? }`, for `extensions.off`, `skills.off`, `mcp.off` and `tools.core`. It writes with `writeSetting`, so the file is what a hand edit leaves: 2-space JSON, other keys kept.
  - The list written is the one that layer sees with one change: its own, or for the project the user's when it has none, or the default. So turning `tally` off in a file with no `extensions.off` writes `["example", "tally"]`, keeping the default's `example` off.
  - A user write that the project's list shadows is still written, and answered with a `notice` saying it has no effect in that folder.
  - Each tab has one "Switches write to" choice (your config.json, or the project's). A switch is a `<button role="switch" aria-checked>`, so Space and Enter work.
- **Routes** (`src/serve/extensible-api.ts`): `GET /api/settings/extensions|skills|mcp`, `POST /api/settings/mcp/refresh { cwd?, name? }`, `GET /api/memory[?q=]`, `GET /api/memory/one`, `POST /api/memory/edit|supersede|delete`.
  - **Extensions** are loaded one at a time with every other name off, so one that throws is shown with its error and hides nothing. Off extensions are loaded too, to show their tools and commands. "Core" is `tools.core` naming the tool (the `registerTool` `core` flag is not read by `splitTools`).
  - **MCP** "stale" is `catalogue.configHash !== server.hash`. Refresh is `new McpServers([server]).start(name)` then `stopAll()`, all servers in parallel. Refresh-all skips servers `mcp.off` names.
- **Memory** (`src/memory/edit.ts`): list (files, both layers, superseded and bad files included), search (refreshes the index, then `MemoryIndex.search`), edit (description, type, tags, pinned, body, expires), supersede and delete.
  - Every write goes through a temporary file and a rename, then `MemoryIndex.refresh(cwd)`.
  - Frontmatter is rewritten in a fixed order. Fields Quartermaster does not know are kept.
  - Supersede writes a new file named `memoryId(description)`, with `created` today, and sets the old file's `supersededBy`. A memory already superseded cannot be superseded again (409).
  - Delete moves the file to `<memory folder>/.deleted/`, adding a timestamp to the name if one is already there. `memoryFilesIn` reads no subfolders, so the bin is never indexed.
  - Ticket 10's write path can reuse `memoryFileText` and the module.
- **The Prompts tab.** `previewPrompts` is now async and builds the tool set as the Session constructor does: it loads the folder's extensions (their factories run, as at a start, and are closed and cleaned up after), applies `skills.off`, and passes the late server names to `catalogueText`.
  - The preview gains `memory { text, index, pinned }` (each memory with its layer), `catalogue { text, sources: [{ source, by, tools }], late } | null` and `extensions`. `toolSources` covers extension tools sent in full.
  - The page shows `{{skills}}`, `{{memory}}` and "Behind the lookup" with their sources.
  - The byte-for-byte test is extended in `serve-settings.test.ts`, with an extension (one core tool, one behind the lookup), skills of both layers, memories of both layers, an MCP server with a catalogue and one late source.
- **Labels.** `exchange.ts` gains `MessageSource` (`developer`, `extension`, `skill`, `memory`, `handoff`, `quartermaster`), `messageSource(event, handoff)` and `handoffMessage(events)`.
  - A Handoff is the first user message no extension or note put there in a record with `started_from`. It is labelled "Handoff (from session <8 chars>)".
  - `by: "quartermaster"` is labelled "Quartermaster", ready for ticket 07's reminder if it records that way.
  - Every Exchange user item carries `source`; the page renders it as `data-source`.
  - The Inspector labels every user part, the developer's own as "you". A part gains `typed`, shown as "typed: …" when the part is open.
  - `lookup_added` is now an Exchange item, "fx's tools joined the lookup: …".
  - Ticket 10's events are not labelled yet.
- **Ticket 04's note fixed.** `LiveStatus` gains `waitingFor: { kind: "permission" } | { kind: "dialog", by }`, and the sidebar says "waiting for an answer to <extension>'s dialog". `serve-session-events.test.ts` expects the new field.
- **Tests:**
  - `test/serve-extensible-settings.test.ts`: each tab over HTTP, and writes equal to hand edits.
  - `test/labels.test.ts`: each source from record events.
  - `test/ui-settings-extensible.test.ts`: Playwright, one test per tab, the Prompts parts, Exchange and Inspector labels, and a Handoff's label.
  - Additions to `extension-events.test.ts` (source and typed) and `ui-dialogs.test.ts` (the waiting words).
  - The fixture is `test/fixtures/extensions/settings/tally.ts`.
- **Merge points.**
  - `src/settings.ts`: two schema sections after `extensions`.
  - `src/runner.ts`: one line, `discoverSkills(this.cwd, settings.skills.off)`.
  - `src/serve/server.ts`: one route registration.
  - `src/serve/live-sessions.ts`: `LiveStatus`.
  - `ui/state/session-list.ts`: `waitingWords`.
  - `ui/style.css`: rules placed after `#settings-table`, not at the end.
  - `ui/components/exchange.tsx`: the user item and a `lookup_added` case.
  - `ui/state/sessions.ts` is untouched.
