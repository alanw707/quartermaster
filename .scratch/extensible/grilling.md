# Milestone five grilling: the paper trail

Started 2026-12-09. Each round's questions, the recommendation, and the answer. The spec (`spec.md`) is written from this once the developer confirms shared understanding.

## Facts found

- `qm.exe` is built by `bun build --compile`. A compiled Bun executable can `import()` a `.ts` or `.js` file from disk at runtime, with types stripped (checked by experiment, Bun 1.4.5). So extensions need no build step and no jiti.
- Request verification (`src/requests.ts`) captures the bytes actually sent and stores them as content-addressed blocks. Anything an extension did to a request would still *verify*. The risk is that the record could fail to *explain* the request, or that a continued session could rebuild a different conversation.
- The runner calls `runAgentLoop` itself (not pi-agent-core's `Agent`), with `convertToLlm` as an identity. It uses `beforeToolCall` (permissions), `afterToolCall` (output cap) and `shouldStopAfterTurn` (interrupt). It does not use `transformContext`, `getSteeringMessages` or `getFollowUpMessages`.
- pi-agent-core 0.73.1:
  - Steering is checked after the whole tool batch of an assistant turn has finished. The remaining calls are not skipped.
  - Follow-ups are checked only when the loop would otherwise stop.
  - Queue modes are `one-at-a-time` and `all`.
- ADR-0006 puts every extension and MCP tool behind a lookup tool. No lookup tool exists yet.
- Pi's coding agent (`earendil-works/pi`):
  - **Extensions:** loaded with jiti, from one level of `extensions/`.
  - **Events that change what is sent without a record:** `context`, `context_with_system`, `before_agent_start` (system prompt per turn), `message_end`, `before_provider_request`.
  - **Messages from an extension:** `sendMessage` with `deliverAs: steer | followUp | nextTurn`.
  - **Skills:** listed in the system prompt by name, description and path; the model reads `SKILL.md`; `/skill:name args` loads one.
  - **Templates:** `<name>.md` with frontmatter `description` and `argument-hint`, and arguments `$1`, `$@`, `$ARGUMENTS`, `${@:N}`, `${@:N:L}`, `${1:-default}`.
  - **Keys:** Enter steers, Alt+Enter queues a follow-up.
  - **Trust:** project extensions, skills and templates wait for a trust prompt.

## Round 1 (answered: all defaults)

1. **The central rule.** Every request follows from the record. An extension changes what the model sees only by appending a recorded event first:
   - **Tools:** registered at load, before `session_start`, so they join the fixed set.
   - **System prompt:** a section added at start only, its source recorded.
   - **Messages:** appended, never rewritten or removed, each carrying `by`.
   - **Tool calls:** an extension may block one, recorded as a `permission` with `how: "extension"`.
   - **Tool results:** an extension may change one before it is recorded, with `changedBy`.
   - **Not offered:** `convertToLlm` stays an identity, and there is no `context` hook.
   - **Test:** each request's messages, rebuilt from the recorded events alone, equal its blocks.
2. **Where extension and MCP tools sit.** Behind the lookup (ADR-0006), as two pieces:
   - `tool_search` returns schemas;
   - a `use_tool { name, arguments }` wrapper calls them, so the tool definitions stay byte-identical for the whole session.
   - Config `tools.core` promotes a tool to a full definition.
3. **Loading.**
   - **What loads:** `*.ts`/`*.js` and `<dir>/index.ts` from `~/.quartermaster/extensions/`, then `.quartermaster/extensions/`. A project file of the same name replaces the user's.
   - **When:** the factory runs once per session, at start, and the file is re-imported when its hash changes.
   - **Recorded:** `session_start.extensions` lists `{ name, path, sha256, layer }`.
   - **Failure:** a factory that throws stops the session start.
   - **Off switch:** `extensions.off` in config.
   - **Trust:** no gate.
   - **Dependencies:** an extension's own `node_modules` is used; Quartermaster installs nothing.
4. **Plan mode as a toggle.** Answered with defaults, then **withdrawn by the developer**:

   > I now think that we don't need a separate plan mode, we should always plan and think about how to strategize and break down into tasks before we work on anything

   **New:** the developer also wants a hook that analyses a session, runs a retrospective, looks for things to improve, and memorises the mistakes. That is in the default workflow.

## Round 2 (answered: all defaults, with three changes)

5. **Always plan first.** The default `SYSTEM.md` says to plan first, and a task-list tool is built in as an extension, on by default. Writes are not gated on a plan.
6. **Retrospective and memory in this milestone.**
   - **The run:** a last turn in the same session, from `RETRO.md`. It is started by `/retro`, and by `retro.auto: "end"` for sessions of 5 or more turns.
   - **What it returns:** Improvement Proposals, which the developer approves.
   - **Built as:** a built-in extension.
   - **Memory's shape:** reopened by the developer; see round 3.
7. **Steering.**
   - **Enter while the agent works:** steers, delivered after the current tool batch (Pi's default). No calls are skipped.
   - **Ctrl+Enter:** queues a follow-up.
   - **In the app:** queued messages wait as chips above the composer.
   - **In the record:** a queued message is recorded only when it is delivered, as a `user_message` with `delivery`.
8. **Events.**
   - **Offered:** `session_start`, `input` (may transform; the record keeps `typed`), `turn_start`/`turn_end`, `tool_call` (block only), `tool_result` (patch, recorded with `changedBy`), `session_ending` (may run one more turn) and `session_end`.
   - **Messages:** `sendMessage` with `deliverAs: steer | followUp | nextTurn`, recorded with `by`.
   - **Not offered:** `context`, a per-turn system prompt, `message_end` rewrites and `before_provider_request`.
9. **Dialogs.** `confirm`, `select`, `input` and `notify`, sent over the event stream; `qm run` asks them as text. Each answer is recorded as a `dialog` event.
10. **Skills.**
    - **Where:** `~/.quartermaster/skills/`, `~/.agents/skills/`, `.quartermaster/skills/` and `.agents/skills/`.
    - **In the prompt:** listed through `{{skills}}`, fixed at start.
    - **Reading:** `read` may read the listed skill folders.
    - **Commands:** `/skill:name args` loads one and is recorded with its source and hash.
11. **Prompt templates as their own folder.** Withdrawn by the developer:

    > do we need both skills and commands? seems like just skills which can also be commands?

12. **The MCP bridge.**
    - **Config:** `mcp.json` in the common `mcpServers` format.
    - **Transports:** stdio and HTTP.
    - **Tools:** named `mcp__server__tool`, behind the lookup.
    - **Permissions:** calls ask unless the tool is `readOnlyHint`.
    - **Network log:** HTTP calls are logged.
    - **Out:** OAuth, resources and prompts.
    - The developer adds:

      > I don't want to always load MCP, only send when we're using a MCP, if we can, I'd like to do the same with tool definitions

**Memory.** Reopened by the developer:

> for memory, I was thinking about leverage database for better context management and we can build a better retrieval system like RAG?

**Fact:** the built-in tool descriptions total 1.2 KB. With their schemas, the seven tool definitions are a few KB, under a thousand tokens. They sit at the front of every request and are read from the cache after the first.

## Round 3 (answered: all defaults)

13. **Skills only, no separate commands.**
    - **Commands:** every skill is also `/name args`, using Pi's argument syntax. A body with no placeholder gets "User request: …" appended.
    - **Frontmatter:** `argument-hint`, and `disable-model-invocation` for a command-only skill.
    - **Format:** folder-with-`SKILL.md` only.
    - **Precedence:** built-in and extension commands win over a skill of the same name, with a warning.
14. **Tools.**
    - **Sent in full:** the seven built-ins, the task list, `tool_search`, `use_tool` and `memory_search`.
    - **Behind the lookup:** every other tool. `tools.core` promotes one; `tools.lookup` demotes a built-in.
    - **What the model knows exists:** `tool_search`'s description has a one-line-per-source catalogue, fixed at start.
15. **MCP servers start lazily.**
    - **Search:** `tool_search` searches a cached catalogue per server, kept in `~/.quartermaster/mcp-catalogue/<server>.json` and keyed by a hash of the server's config.
    - **Start:** a server starts on its first `use_tool` call, or when it has no catalogue yet.
    - **Stop:** at session end.
    - **Refresh:** a button in Settings.
16. **Memory store.**
    - **The truth:** files, one memory per markdown file with frontmatter (`description`, `pinned`, `tags`, `created`, `fromSession`), in `~/.quartermaster/memory/` and `.quartermaster/memory/`.
    - **The index:** `~/.quartermaster/index.db` (SQLite FTS5), derived from the files and rebuildable.
17. **Memory retrieval**, every channel recorded:
    - **Pinned:** pinned memories (2 KB cap) go into `{{memory}}` at start.
    - **Automatic recall:** before each of the developer's messages, the top 3 unseen matches go in as an appended note with `by: "memory"`.
    - **On demand:** a `memory_search` tool.
    - **Ranking:** BM25 now; embeddings later.
18. **Retrospective proposals.**
    - **Kinds:** add, edit or remove a memory file; or edit an `AGENTS.md`, a prompt file or a skill.
    - **Mistakes:** recorded as rules with `tags: [mistake]`.
    - **Review:** a Proposals list in the drawer.
    - **In the record:** `improvement_proposal` and `proposal_decision` events.
19. **The app.**
    - **Settings:** Extensions, Skills, MCP and Memory tabs.
    - **Prompts tab:** shows `{{skills}}`, `{{memory}}` and the catalogue.
    - **Inspector and Exchange:** label every part by its source.
    - **Network log:** HTTP MCP calls.
    - **Session header:** lists the extensions.

**Handoffs.** Reopened by the developer:

> we can probably re-look at how we do auto compact / hand off, now that we are using database for memory, maybe we don't need to create the hand off document we can just compact into our memory system

## Round 4 (answered: all defaults; shared understanding confirmed)

Before this round the developer asked for research into open-source agent memory projects; it is summarised in `memory-research.md`.

20. **The Handoff stays as the working state.** ADR-0002 is amended. Three changes:
    - One last turn drafts both the Handoff and the retrospective's proposals.
    - The Handoff may refer to memories by id instead of repeating them.
    - Handoffs are indexed as their own searchable kind, never recalled automatically.
21. **Memory refinements.**
    - **Pinned tier:** `{{memory}}` is an index, one line per memory (4 KB cap); whole pinned memories are capped at 1 KB.
    - **Progressive disclosure:** recall notes and `memory_search` list matches compactly, and `memory_get` fetches a body.
    - **Types:** `user | feedback | project | reference | mistake`, with a rule not to save what is derivable.
    - **Reconciliation:** add, update, supersede or nothing, each against the top 5 neighbours. A superseded memory is marked `supersededBy`, never deleted.
    - **Lifetime:** an optional `expires`. Strength is counted from records, with pruning proposed after 60 unused days.
    - **Later:** embeddings, graph links, background consolidation.
22. **The ADRs.**
    - **New:** ADR-0013 (extensions append to the record), ADR-0014 (the lookup and lazy MCP; ADR-0006 points to it) and ADR-0015 (memory is files, the index is derived, retrieval is recorded).
    - **Amended:** ADR-0002.
    - **Glossary:** updated.
23. **The tickets.** Twelve, as proposed. 01, 05, 06 and 09 can start at once.

**The developer's goal for memory**, stated on confirming:

> our goal for the memory is so that we have a very good design that we can stay in a session as long as we want while keeping us operating in the smart zone with under 40% of full context window while not losing context

The spec takes it as follows.

- **Working within one session ≈ working along a Session Chain.** Handoffs happen at 40% of the context window (`handoff.contextShare` default 0.8 → 0.4). Auto-continue is on by default (`handoff.autoContinue` false → true), with a higher run limit (`autoContinueLimit` 3 → 10).
- **What carries over:**
  - the Handoff carries the working state, read whole;
  - memory carries the lasting facts, recalled when relevant;
  - the task list carries over through the Handoff.

  Together they are what "not losing context" means.
- **Why these defaults move:** they follow directly from the stated goal and are flagged to the developer in the hand-back for a veto.

**Confirmed (2026-12-09):** the developer kept the new Handoff defaults (`handoff.contextShare` 0.4, `handoff.autoContinue` true, `handoff.autoContinueLimit` 10).
