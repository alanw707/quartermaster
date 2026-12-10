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

**Status:** not started

**Covers stories:** 2, 49–51

- [ ] Each tab writes the same files that hand-editing does, and shows sources.
- [ ] Memory edits update the index.
- [ ] The Prompts tab equals the next session's first request, byte for byte (the existing test extended).
- [ ] Playwright for each tab and for the labels.

## Comments
