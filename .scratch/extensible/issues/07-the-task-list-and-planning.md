# 07: The task list and planning

**What to build:** the first built-in extension, written against the public API only.

- **The tool.** `tasks { items: { content, status: "pending" | "in_progress" | "done" }[] }` replaces the whole list each time. It is read-only, so it never asks. Its description is a prompt file. The built-in default config puts it in `tools.core`.
- **The reminder.** At `turn_end`, when the turn made no tool calls and tasks are still open, the extension sends a followUp reminder (prompt file `TASKS-REMINDER.md`), once per turn and never twice in a row.
- **Across a Handoff.** At `session_start` of a session with `started_from`, it reads the earlier session's last `tasks` call and, when tasks were open, appends them as a recorded message.
- **Planning.** The default `SYSTEM.md` gains the planning paragraph: break the work into tasks with the task list before acting, keep it current, and mark each done.
- **The app.** The latest list is pinned above the composer, collapsible, and shown from the record when a session is reopened. The tool card shows the list.

**Blocked by:** 02, 03

**Status:** done

**Covers stories:** 30–32

- [x] The fake provider calls `tasks`. The tool is in the first request's definitions, and calls never prompt.
- [x] A turn ending with open tasks and no tool calls gets one reminder.
- [x] A session from a Handoff starts with the open tasks message.
- [x] Playwright: the pinned list updates as calls arrive.

## Comments

**2026-12-10, ticket 07 built** (branch `claude/m5-ticket-07-tasks-e6362e`, on `milestone-5-extensible` after tickets 01–06, 08, 09 and the UI redesign).

- **Where it lives.** `extensions/tasks/index.ts`, the third entry in `BUILTIN_EXTENSIONS`, loaded in every session (no `wanted`). It imports only the extension API's types, plus `node:fs` to read the earlier session's record. `extensions.off: ["tasks"]` switches it off.
- **The tool.** `tasks { items: { content, status }[] }`. `status` is a plain string `enum` (`pending`, `in_progress`, `done`), not a TypeBox union of literals: every provider's schema dialect takes an enum. Each call replaces the list. The result is one line per task, `[in progress] Rename it`, and `details.items` holds the list. It is `readOnly`, so every call is allowed and recorded as `how: "read_only"`; it is registered with `{ core: true }`, and `DEFAULT_SETTINGS.tools.core` is now `["tasks"]`. A config that sets `tools.core` replaces that list whole, so it must name `tasks` to keep it in full.
- **Prompt files.** Three new built-ins in `BUILTIN_PROMPTS`, so they appear in Settings' Prompts list and can be replaced per user or project:
  - `tools/tasks.md`: the tool's description;
  - `TASKS-REMINDER.md`: the reminder;
  - `TASKS-HANDOFF.md`: the carried-over message, with `{{tasks}}` (the open tasks, one per line). The ticket named only the first two, but ADR-0012 wants every text the model reads in a file.
- **New extension API: `qm.prompt(name)`** (in `src/extensions.ts` and the shipped `.d.ts`). It resolves a prompt file as the session's own are resolved (project, user, built-in; `resolvePrompt`), only while the factory runs. Each name read and its source join `session_start.prompts`; a project file joins `session_start.projectFiles`. `SessionExtensions.prompts` is optional, so `noExtensions()` and hand-built stand-ins need no change. Only names with a built-in text resolve. Ticket 10 can read `RETRO.md` the same way.
- **The reminder.** `turn_start` resets a count that `tool_call` raises. At `turn_end`, with no calls, tasks open, the turn `ok` and not interrupted, and no reminder at the previous turn without calls, it sends `TASKS-REMINDER.md` with `deliverAs: "followUp"`. The turn is over by then, so ticket 03's rule makes it wait: it is recorded as `user_message { by: "tasks", delivery: "nextTurn" }` and sent before the developer's next message. It does not start a turn of its own (no `triggerTurn`), so a model that stopped to ask a question is not pushed on. A turn with tool calls re-arms it.
- **Across a Handoff.** At `session_start` (not continued) the extension reads `started_from.sessionId`, then `<home>/sessions/<id>.jsonl`, for the last `tasks` call whose result was not an error (direct or through `use_tool`). When tasks were open it sends `TASKS-HANDOFF.md` as `nextTurn`, which goes in the first request, before the Handoff text. Done tasks are not carried. A continued session (`qm continue`) restores its list from its own record instead.
- **Planning.** `SYSTEM.md` gains the paragraph, second in the file. It names the tasks tool even when the extension is switched off.
- **The app.**
  - `ui/components/task-list.tsx`: `latestTasks(entries)` reads the list from the session's entries, both live `tool` entries and recorded `tool_call` items (through `shownCall`, so `use_tool` works). So the pinned list is the record's last list when a page opens a session, and nothing new is kept in `ui/state/sessions.ts`.
  - `PinnedTasks` sits at the top of the docked composer form, above the queue chips. It is a `region` named "Task list" with a toggle button ("Tasks · 1 of 3 done"; collapsed, it adds the task in progress) and a list capped at 9.5rem. In progress uses `--running`, done is muted and struck through. Only the redesign's tokens are used; the rules sit after the `#queue` block in `style.css`, not at its end.
  - The tool card: a `tasks` call's heading reads "1 of 3 done" and its body is the list.
- **Tests.**
  - `test/tasks.test.ts` covers every checkbox, plus no reminder when all is done, no carry-over when nothing was open, project prompt files replacing the built-ins and listed as project files, and `extensions.off`. The sandbox's cleanup runs the hash and rebuild checks on every record, the reminder and carried message included.
  - `test/ui-tasks.test.ts` (Playwright): the list updates as two calls arrive, collapses and expands, shows in the cards, and is read back from the record by a fresh page.
- **Seen, not done.** The pinned list is shown only while the composer is (a running session). A session started from a Handoff shows no pinned list until its model calls `tasks`; the carried tasks are in its first message. When a Handoff is drafted with tasks open, the drafting turn's `turn_end` leaves a reminder waiting, and it is dropped when the session ends, as ticket 03 says. That costs nothing, but `qm run` shows it as waiting.
- **Merge points.**
  - `src/settings.ts`: the `tools.core` default.
  - `src/prompts.ts`: three imports and `BUILTIN_PROMPTS` entries, after `use_tool`.
  - `src/extensions.ts`: `ExtensionApi.prompt`, `SessionExtensions.prompts`, and the `prompt()` method beside `registerCommand` in `loadExtensions`. Plus the `.d.ts`.
  - `src/runner.ts`: one line, `session_start.prompts` merges `options.extensions.prompts`.
  - `extensions/index.ts`: one entry at the end of the list.
  - `prompts/SYSTEM.md`: a paragraph after the first line.
  - `ui/components/composer.tsx`: one import and `<PinnedTasks>` before `<QueueChips>`.
  - `ui/components/tool-card.tsx`: a `tasks` case in `subject`, `Body` and `status`.
  - `ui/style.css`: a block after `#queue`.
  - `src/prompt-preview.ts` (**ticket 11 reworks this file**): the preview must equal a new session's first request, and every session now sends `tasks` after the built-ins. The preview does not load extensions (it is synchronous). It adds the `tasks` definition itself when `extensions.off` leaves the extension on and `tools.core` names it, built from `tasksParameters(Type)` (exported by the extension) and `tools/tasks.md`. Its `toolSources` and `projectFiles` gain the task list's prompt files too. If ticket 11 makes the preview load extensions, this special case should go.
- **Other tests changed**, because every session now loads `tasks (builtin)` and sends `tasks` after the memory tools. Their exact extension and tool lists, the CLI header, `session_start.prompts` and the old system prompt (`PLANNING`) gain the task list:
  - `continue`, `extensions`, `lookup-session`, `mcp-session`, `memory`, `prompts`, `search-tools`, `tools`;
  - `serve-settings`, `ui-layout`, `ui-settings`.

  Tests on branches merged later that pin `extensions: []` or a full tool list will need the same change.
