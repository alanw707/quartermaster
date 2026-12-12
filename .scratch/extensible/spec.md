# Milestone five: Extensible

Tickets 01–11 shipped. Ticket 12 has partial desktop and record evidence. The full live extension and multi-provider walkthrough remains open. See the [roadmap](../roadmap.md) for current acceptance criteria.

Labels: ready-for-agent

## Problem Statement

Quartermaster can carry a day's work now. But it does only what is built into it, and it forgets.

- **It can't be extended without changing the core.** A new tool, command or behaviour means editing `src/`. Pi's appeal is that a small engine grows through extensions, skills and templates; Quartermaster has none of these.
- **It knows nothing outside its seven tools.** There is no way to reach an MCP server, and no way to keep a large tool collection from bloating every request.
- **I can't speak while it works.** The composer waits until the turn ends. A correction, or the next thing to do, has to wait too.
- **It doesn't plan.** It acts on the first reading of a request, with no visible breakdown of the work.
- **It doesn't learn.** A mistake made today will be made again tomorrow. Nothing a session finds out outlives it except the Handoff, and the Handoff belongs to one task.
- **Long work leaves the smart zone.** A session runs until 80% of the context window before it hands off. A model is at its best well below that.

## Solution

The engine grows by extension, without giving up the record.

- **The central rule** (ADR-0013): an extension changes what the model sees only by appending to the record. Each request still follows from the recorded events, not only verifies against the bytes sent.
- **Extensions:** TypeScript or JavaScript files in `~/.quartermaster/extensions/` and `.quartermaster/extensions/`, loaded with no build step. They can register tools and commands, listen to events, send recorded messages, and show simple dialogs in the app.
- **Skills** in the Agent Skills format, which are also slash commands. There are no separate prompt templates.
- **Tools behind a lookup** (ADR-0014): built-ins are sent in full. Every extension and MCP tool is found by `tool_search` and called through `use_tool`, so its schema reaches the model only when used. MCP servers start only when used.
- **Steering and follow-ups:** Enter while the agent works steers, and Ctrl+Enter queues a follow-up.
- **Three built-in extensions** prove the API:
  - **the task list:** the model plans before it acts, and the plan is pinned in the app;
  - **the retrospective:** at the end of a session, it proposes what to remember and what to change;
  - **the MCP bridge.**
- **Memory** (ADR-0015): one markdown file per memory, searched through a derived SQLite index. It reaches the model as a pinned index, automatic recall before each message, and search tools, every piece recorded.
- **The smart zone.** Sessions hand off at 40% of the context window and carry on automatically. The Handoff carries the working state, and memory carries the lasting facts, so long work feels like one session without filling one.

See `.scratch/roadmap.md` for where this sits: milestone six is a week of real use. The grilling that decided this spec is `.scratch/extensible/grilling.md`; the memory research is `.scratch/extensible/memory-research.md`.

## User Stories

### The central rule

1. As a developer, I want every request a session sends to follow from its recorded events (its messages rebuilt from the record equal the messages sent, one by one), so that an extension can never change what the model sees without the record saying so and why.
2. As a developer, I want each part of a request that an extension, a skill or memory put there labelled with its source in the Inspector and the Exchange, so that I can always tell where a line came from.

### Extensions

3. As a developer, I want to drop a `.ts` or `.js` file (or a folder with `index.ts`) into `~/.quartermaster/extensions/` or `.quartermaster/extensions/` and have the next session load it with no build step, so that extending Quartermaster is as easy as writing a script.
4. As a developer, I want a project's extension of the same name to replace mine, as prompt files do, and any extension to be switched off in config (`extensions.off`), so that a project can tailor behaviour and I can always turn it off.
5. As a developer, I want each session to load its extensions once, at start, and record each one's name, path, layer and SHA-256 in `session_start`, so that editing an extension affects only later sessions and the record says exactly which code ran.
6. As a developer, I want an extension that throws while loading to stop the session start with its file named, so that a broken extension is never silently half-loaded.
7. As a developer, I want project extensions to load with no trust prompt and be listed in the session header beside other project files, so that every folder stays trusted (ADR-0012) and nothing is hidden.
8. As a developer, I want `registerTool` to add a tool to the session's fixed set at start, so that extensions add capabilities without changing tools mid-session (ADR-0006).
9. As a developer, I want `registerCommand` to add a slash command that the composer lists and runs like `/handoff`, so that extensions add commands without app changes.
10. As a developer, I want these events, each able to do only what is listed, so that extensions can react to a session without rewriting it:
    - `session_start`, `session_end`: notification only;
    - `input`: transform my typed text before it is recorded (the record keeps what I typed and what was sent, with `changedBy`), or handle it;
    - `turn_start`, `turn_end`: `turn_end` may append a message;
    - `tool_call`: block the call with a reason, recorded as a permission decision `how: "extension"`;
    - `tool_result`: change the result before it is recorded, with `changedBy`;
    - `session_ending`: run one more turn before the session ends.
11. As a developer, I want `sendMessage(text, { deliverAs: "steer" | "followUp" | "nextTurn", triggerTurn })` to append a recorded user-role message marked with the extension's name, so that extensions can tell the model things in the open.
12. As a developer, I want extensions to show simple dialogs (`confirm`, `select`, `input`, `notify`) in the app, and as text prompts in `qm run`, with each answer recorded, so that an extension can ask me things and the record says what I answered.

### Skills

13. As a developer, I want skills (a folder with `SKILL.md`, in the Agent Skills format) found in `~/.quartermaster/skills/`, `~/.agents/skills/`, `.quartermaster/skills/` and `.agents/skills/`, so that skills written for other agents work here.
14. As a developer, I want the skills listed by name, description and path in the system prompt at start (`{{skills}}`), and the model able to read them even outside the session's folder, so that the model loads a skill when it needs it.
15. As a developer, I want every skill to also be a slash command, `/name args`, with Pi's argument syntax (`$1`, `$@`, `$ARGUMENTS`, `${@:N}`, `${@:N:L}`, `${1:-default}`), so that one concept covers both skills and prompt templates.
16. As a developer, I want `disable-model-invocation: true` to make a skill command-only (left out of `{{skills}}`), and `argument-hint` shown in the composer's menu.
17. As a developer, I want a skill run as a command recorded with what I typed and the skill's source and hash, so that the expanded text is traceable.

### Tools and MCP

18. As a developer, I want the built-in tools, the task list, `tool_search`, `use_tool`, `memory_search` and `memory_get` sent in full, and every other tool found through `tool_search` and called through `use_tool`, so that a large tool collection costs nothing until it is used.
19. As a developer, I want `tool_search`'s description to name what is behind it (one line per MCP server or extension, with a tool count), fixed at start, so that the model knows what to search for.
20. As a developer, I want `tools.core` to promote a tool to a full definition and `tools.lookup` to put a built-in behind the lookup, so that I decide what is sent up front.
21. As a developer, I want permission rules, yolo and prompts to apply to the tool `use_tool` calls, by its own name, so that the lookup never bypasses permissions.
22. As a developer, I want MCP servers configured in `~/.quartermaster/mcp.json` and `.quartermaster/mcp.json` in the common `mcpServers` format (stdio and streamable HTTP), so that my existing server configs work.
23. As a developer, I want an MCP server started only when a session first uses it, with `tool_search` answered from a cached catalogue of its tools, so that sessions that do not use MCP never pay for it.
24. As a developer, I want MCP tool calls to ask permission unless the tool declares `readOnlyHint`, and always-allow rules to work for them, so that MCP is as safe as the built-ins.
25. As a developer, I want calls to HTTP MCP servers in the network log, so that nothing leaves my machine unseen.

### Steering and follow-ups

26. As a developer, I want Enter while the agent works to queue a steering message, delivered after the current batch of tool calls and before the next request, so that I can correct course without stopping it.
27. As a developer, I want Ctrl+Enter to queue a follow-up, delivered when the agent would otherwise stop, so that I can line up the next task.
28. As a developer, I want queued messages shown above the composer, editable and removable until delivered, and returned to the composer when I stop the turn, so that nothing I typed is lost or sent by surprise.
29. As a developer, I want a queued message recorded only when it is delivered, as a `user_message` with `delivery: "steer" | "followUp"`, so that the record holds exactly what the model saw, when it saw it.

### Planning

30. As a developer, I want the default system prompt to tell the model to break work into tasks before acting, so that it plans before it touches anything.
31. As a developer, I want a task list tool (steps pending, in progress, done) that never asks permission and is pinned above the composer, so that I can see the plan and its progress.
32. As a developer, I want a turn that ends with tasks still open to get a recorded reminder, and a session started from a Handoff to start with the open tasks, so that the plan survives turns and Handoffs.

### Memory

33. As a developer, I want each memory to be one markdown file with frontmatter (`description`, `type`, `pinned`, `tags`, `created`, `fromSession`, `expires`, `supersededBy`) in `~/.quartermaster/memory/` (mine) or `.quartermaster/memory/` (the project's), so that memory is readable, greppable and can be committed with a project.
34. As a developer, I want memory types `user`, `feedback`, `project`, `reference` and `mistake`, with mistakes written as the rule to follow, so that lessons are phrased to be used.
35. As a developer, I want a SQLite index (`~/.quartermaster/index.db`, FTS5, BM25) derived from the memory files and rebuildable at any time, so that search is fast and the files stay the truth.
36. As a developer, I want the system prompt to carry an index of my memories (one line each: id, type, description; 4 KB at most) and the full text of pinned ones (1 KB at most), fixed at start and recorded, so that the model knows what it knows.
37. As a developer, I want the best three matches for each message I send, not yet seen in the session, appended before it as one compact recorded note (id, description, score), so that relevant memories come up without my asking and without rewriting anything.
38. As a developer, I want `memory_search` (compact matches) and `memory_get` (a memory's full text) tools that never ask permission, so that the model can look things up itself.
39. As a developer, I want superseded and expired memories left out of the index, recall and search but kept on disk, so that memory changes are never lossy.
40. As a developer, I want each memory's use (recalled, fetched) counted from the session records, nudging its ranking, so that useful memories rise without a second store.
41. As a developer, I want Handoffs indexed as their own kind, searchable with `memory_search` but never recalled automatically, so that I can find past work without stale task state flooding new sessions.

### The retrospective

42. As a developer, I want `/retro` to run a retrospective as a last turn of the session, and one to run on its own when a session of five or more turns ends by `/end` or by Handoff (`retro.auto`), so that every real session is looked back on.
43. As a developer, I want the retrospective's instruction to be a prompt file (`RETRO.md`), recorded by source and hash, so that I can tune it.
44. As a developer, I want it to propose Improvement Proposals:
    - add, update or supersede a memory, or do nothing, each candidate weighed against its five nearest memories;
    - an edit to an `AGENTS.md`, a prompt file or a skill;
    - removal of memories unused for 60 days or past their expiry,

    so that memory is reconciled, not piled up.
45. As a developer, I want the proposals listed in the drawer with a diff each, to accept, edit or reject, and nothing applied until I do (unless `retro.autoApply`), so that nothing changes behind my back.
46. As a developer, I want each proposal and each decision recorded (`improvement_proposal`, `proposal_decision`), so that the record says what was learned and kept.
47. As a developer, I want a session ending by Handoff to draft the Handoff and the retrospective's proposals in one turn, and the Handoff to refer to memories by id instead of repeating them, so that ending a session costs one cached turn.

### Staying in the smart zone

48. As a developer, I want sessions to hand off at 40% of the context window by default and carry on automatically (up to ten in a row), so that the model works in its best range and long work feels like one session.

### Seeing it

49. As a developer, I want Settings tabs, each item with its source and an on/off switch:
    - **Extensions:** with their tools and commands;
    - **Skills;**
    - **MCP:** servers, catalogue age, and a Refresh button;
    - **Memory:** browse, search, edit, pin, delete.
50. As a developer, I want the Prompts tab to show the `{{skills}}` and `{{memory}}` parts and `tool_search`'s catalogue, as a new session in the chosen folder would get them.
51. As a developer, I want the session header to list the extensions in use, and the Exchange to show extension messages, dialogs, blocked calls, recall notes and transformed input with their source.
52. As a developer, I want the app rebuilt and reinstalled after each merged ticket, as in milestone four.

## Implementation Decisions

- **The central rule** (ADR-0013).
  - The runner keeps `convertToLlm` an identity and offers no hook on the messages, the system prompt or the request body. Pi's `context`, `context_with_system`, per-turn `before_agent_start`, `message_end` and `before_provider_request` have no equivalent.
  - Everything an extension adds goes in as an event before it can be sent:
    - **Message events:** `user_message` gains optional `by` (extension name, `"memory"`, a skill), `typed` (what the developer typed, when it differs), `changedBy`, `delivery` and `skill: { name, source, hash }`.
    - **Results and decisions:** `tool_result` gains optional `changedBy`; `permission` gains `how: "extension"` with `by`.
    - **New events:** `dialog { by, kind, title, options?, answer }`, `improvement_proposal`, `proposal_decision`.
  - A new check, used by tests and by `qm request`: rebuild the message list from the record's message events and compare it, message by message, with the request's message blocks. Today's hash verification stays as it is.
- **Extensions.**
  - **Loading:**
    - Each `*.ts`, `*.js` and `<dir>/index.{ts,js}` one level deep is loaded with `import()`. The compiled `qm.exe` can import TypeScript from disk (checked with Bun 1.4.5), so there is no jiti and no build.
    - The import URL carries the file's hash, so an edited file is imported afresh.
    - The project layer replaces the user layer by name.
    - `extensions.off` lists names.
  - **The factory:** the default export, sync or async, called once per session in the `Session` constructor's start path, before `session_start` is written. Registration is closed once `session_start` is written.
  - **Recorded:** `session_start.extensions: { name, path, layer, sha256 }[]`. Project extensions join `projectFiles`.
  - **The API object:**
    - `registerTool(tool, { core? })`, where `tool` has `name`, `label`, `description`, TypeBox `parameters`, `readOnly?` and `execute`;
    - `registerCommand(name, { description, argument?, whileBusy?, run(args, ctx) })`;
    - `on(event, handler)`;
    - `sendMessage`;
    - `ui.confirm`, `ui.select`, `ui.input`, `ui.notify`;
    - `session`: id, folder, model, read-only;
    - `record`: read-only access to the session's events;
    - `paths`: home, project.
  - **Commands:** registered commands join `COMMANDS` per session, beside `handoff` and `end`.
  - **Failures:** a handler that throws is recorded as a `warning` naming the extension, and the session goes on, except at load.
  - **Types:** a `quartermaster` types module, `@quartermaster/extension`, is shipped next to `qm.exe` for editors. It is not required.
- **Built-in extensions** live in `extensions/` in the repository, are bundled into `qm.exe`, and are written against the same API as the developer's: the task list, the retrospective and the MCP bridge. They are listed with `layer: "builtin"`, and each can be switched off by name.
- **Dialogs.**
  - `qm serve` sends a `dialog_asked` stream event and takes the answer on `POST /api/sessions/:id/dialogs/:dialogId`.
  - `qm run` asks on the terminal.
  - A dialog open when the session ends answers `undefined`.
  - `notify` is recorded but needs no answer.
- **The lookup** (ADR-0014).
  - **Built-in tools:**
    - `tool_search { query }` returns the matching tools' names, descriptions and schemas;
    - `use_tool { name, arguments }` validates the arguments against the schema, then runs the tool.
  - **Permissions:** checked on the named tool, and the `permission` event records both names.
  - **The catalogue line:** `tool_search`'s description is a prompt file (`tools/tool_search.md`) with a `{{catalogue}}` placeholder, filled at start.
  - **Config:** `tools.core` and `tools.lookup` are lists.
  - The tool definitions stay byte-identical for the session (ADR-0006).
- **MCP bridge.**
  - **Config:** `mcp.json` with `mcpServers`; the project's entries replace the user's by server name.
  - **Client:** the official TypeScript MCP SDK, for stdio and streamable HTTP.
  - **Catalogue:** `~/.quartermaster/mcp-catalogue/<server>.json`, holding each tool's name, description, input schema and annotations, keyed by a hash of the server's config.
  - **Start and stop:**
    - A server starts on its first `use_tool` call, or on `tool_search` when it has no catalogue yet. The catalogue is refreshed then.
    - Servers stop at session end.
    - A schema that changed since the catalogue still runs the call, with a `warning`.
  - **Naming:** tools are named `mcp__<server>__<tool>`.
  - **Permissions:** `readOnlyHint` counts as read-only.
  - **Network log:** HTTP transports go through the network-log `fetch` wrapper, with headers never written.
  - **Not included:** OAuth, MCP resources and prompts.
- **Skills.**
  - **Discovery:** at start, recursively, in the four folders. Frontmatter is validated per Agent Skills: `name` is lowercase with hyphens, 64 characters at most, and `description` is required, 1024 characters at most. An invalid skill is warned about and skipped. On a name clash the first found wins, in the order project `.agents`, project `.quartermaster`, user `.quartermaster`, user `.agents`.
  - **In the prompt:** `{{skills}}` in `SYSTEM.md` lists `- name: description (path)`.
  - **Reading:** the `read` tool may read inside each listed skill folder.
  - **Commands:** skills join `COMMANDS` per session. Built-in and extension commands win, with a warning.
  - **Arguments:** follow Pi's syntax, with shell-style quoting. A body without placeholders gets `\n\nUser request: <args>` when there are arguments.
- **Steering and follow-ups.**
  - The runner passes `getSteeringMessages` and `getFollowUpMessages` to `runAgentLoop`, both in mode `all`.
  - A message is recorded when the loop takes it.
  - **New routes:** `POST /api/sessions/:id/queue { text, kind: "steer" | "followUp" }`, plus edit and delete by id. The stream sends the queue's state.
  - Interrupt hands the queue back to the client.
  - In `qm run`, a line typed during a turn steers; there is no follow-up key there.
- **The task list.**
  - A built-in extension. Its tool, `tasks { items: { content, status }[] }`, replaces the whole list each time, is read-only, and is promoted to core by the built-in default config.
  - At `turn_end` with open tasks and no tool calls, it sends a followUp reminder once per turn. The reminder is a prompt file.
  - At the start of a session with `started_from`, it reads the earlier session's last list and appends it as a recorded message.
  - The app pins the latest list above the composer.
  - The default `SYSTEM.md` gains the planning paragraph.
- **Memory** (ADR-0015).
  - **Files:** `<home>/memory/<id>.md` and `<project>/.quartermaster/memory/<id>.md`. The id is a slug of the description plus a short hash.
  - **The index:** `index.db` is SQLite through `bun:sqlite`, FTS5 over description, tags and body. It is rebuilt when a file's modification time or hash differs, at session start and after every write; `qm memory reindex` rebuilds it all.
  - **In the system prompt:** `{{memory}}` is filled at start with the index lines (4 KB cap, project memories first, then by strength) and pinned bodies (1 KB cap). Their paths and hashes are in `session_start.memory`.
  - **Recall:**
    - Before each developer message (not extension or steering messages), the top 3 BM25 hits, above a threshold and unseen in this session, are appended as one `user_message` with `by: "memory"` and `memories: { id, path, hash }[]`.
    - Settings: `memory.recall` (on), `memory.recallCount` (3).
  - **Strength:** the count of recall and `memory_get` hits in the records of the last 90 days. It is worked out in the index, never stored in the files.
  - **Handoffs:** indexed from session records as kind `handoff`.
  - **Search tools:** `memory_search { query, kind? }` and `memory_get { id }`, both read-only and core.
- **The retrospective.**
  - **Built as:** a built-in extension, through `registerCommand("retro")` and `on("session_ending")`.
  - **The turn:** the instruction comes from `RETRO.md`. The model answers with one JSON block of proposals. For each candidate memory, the extension first appends the five nearest memories, as a recorded message, so the model can reconcile.
  - **With a Handoff:** a session ending by Handoff gets one combined instruction (`HANDOFF.md` then `RETRO.md`), and the drafting turn's output is split into the Handoff and the proposals.
  - **Proposals:** written as `improvement_proposal` events in the ended session's record and listed in the drawer's new Proposals tab. Accepting one writes the file, updates the index and records a `proposal_decision`.
  - **Settings:** `retro.auto` (`"end"` or `"off"`), `retro.minTurns` (5), `retro.autoApply` (off).
- **The smart zone.** Built-in defaults change: `handoff.contextShare` 0.8 → 0.4, `handoff.autoContinue` false → true, `handoff.autoContinueLimit` 3 → 10.
- **`qm serve` additions:**
  - dialogs;
  - the queue;
  - commands from extensions and skills, through the existing route;
  - Settings data for extensions, skills, MCP (with refresh) and memory (list, search, read, write);
  - the Proposals list and decisions.

  All are under the existing token and Host/Origin checks (ADR-0010).
- **ADRs:**
  - **New:** ADR-0013 (the central rule), ADR-0014 (the lookup and lazy MCP), ADR-0015 (memory).
  - **Amended:** ADR-0002 (memory complements the Handoff), and ADR-0006, which points to 0014.

## Testing Decisions

- **Seams.** The same as milestone four:
  - `qm run` over pipes;
  - `qm serve` over HTTP;
  - the page through Playwright with fake providers.

  Fixture extensions, skills and MCP servers (a tiny stdio server written in TypeScript) live under `test/fixtures/`.
- **The central rule.** Every test that makes a record also runs the new per-message rebuild check. A fixture extension that uses every event, `sendMessage` and a dialog must produce a record that passes it.
- **Extensions.** Loading from both layers, replacement by name, `extensions.off`, an edited file picked up by the next session only, a throwing factory stopping the start, and `session_start.extensions` hashes.
- **The lookup and MCP.**
  - The tool definitions are identical across every request of a session.
  - `tool_search` then `use_tool` reaches an extension tool and an MCP tool.
  - Permissions apply to the inner tool.
  - A server is not started by a session that never uses it, which the test checks by the fixture server's start log.
  - The catalogue is reused.
  - HTTP calls appear in the network log without headers.
- **Steering.** A steer sent during a tool call is delivered before the next request, and a follow-up only after the last turn. Both are recorded only on delivery, and the queue returns on interrupt.
- **Skills.** Discovery order and validation, `{{skills}}` in the first request, `read` reaching a user skill, argument expansion cases, and command-only skills.
- **Memory.**
  - Index rebuilt from files.
  - BM25 ranking on a fixture set.
  - The recall note's content and its absence for already-seen memories.
  - Superseded and expired files left out.
  - Pinned and index caps.
  - `memory_get` and `memory_search` results.
- **Retrospective.** The fake provider answers with fixed proposals. Proposals are recorded, accepting writes the file and the decision, and the Handoff-plus-retrospective turn makes one request.
- **The app.** Playwright: queue chips, the dialog, the pinned task list, the Proposals tab, and the new Settings tabs.
- **Manual check.** Real Copilot and Codex, a real MCP server (filesystem or GitHub), a real skill, a day's session chain at 40%, and the installed app clicked through.

## Out of Scope

- **Not in this milestone:**
  - **Pi features left out:** plan mode as a separate mode (replaced by the task list), separate prompt templates (skills cover them), `setActiveTools`, and hooks that rewrite messages or the system prompt (ADR-0013).
  - **Dialogs and UI:** `editor` and `custom` dialogs, widgets, themes, and keyboard shortcuts from extensions.
  - **MCP:** OAuth, resources and prompts.
  - **Packages:** installing extension packages (npm or git); an extension's own `node_modules` is used as found.
- **Later:**
  - embeddings and hybrid search for memory;
  - memory graph links and background consolidation;
  - the session-record search in `index.db`;
  - images; macOS and Linux; code signing and an auto-updater; chief and workers.
- **Unchanged:** one model per session (ADR-0008); no compaction (ADR-0002); every folder trusted (ADR-0012).

## Further Notes

- **Origin.** Scope decided in a grilling session on 2026-12-09. The questions and answers are in `grilling.md`.
- **The developer's goal for memory:** "stay in a session as long as we want while keeping us operating in the smart zone with under 40% of full context window while not losing context". Story 48 and the default changes follow from it. In the design, the long session is a Session Chain:
  - the Handoff carries the working state, read whole;
  - memory carries lasting facts, recalled when relevant;
  - the task list crosses the Handoff.
- **Tickets:**

  | # | Ticket | Blocked by | Stories |
  | --- | --- | --- | --- |
  | 01 | Extension loading, tools and commands | none | 3–9, 51 (header) |
  | 02 | The lookup: `tool_search` and `use_tool` | 01 | 18–21 |
  | 03 | Events, extension messages and the per-message rebuild check | 01 | 1, 2, 10, 11 |
  | 04 | Dialogs | 01 | 12 |
  | 05 | Steering and follow-ups | none | 26–29 |
  | 06 | Skills, also as commands | none | 13–17 |
  | 07 | The task list and planning | 02, 03 | 30–32 |
  | 08 | The MCP bridge | 02 | 22–25 |
  | 09 | Memory: files, index, recall and search | none | 33–41 |
  | 10 | The retrospective and Improvement Proposals | 03, 04, 09 | 42–48 |
  | 11 | Settings tabs, Prompts, Inspector and Exchange labels | 01, 06, 08, 09 | 2, 49–51 |
  | 12 | Manual check against real providers, installed app clicked through | all | 52 |

- **After each merged ticket,** `bun run build:app` runs and the installer is run.
