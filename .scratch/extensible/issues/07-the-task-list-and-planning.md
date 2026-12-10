# 07: The task list and planning

**What to build:** the first built-in extension, written against the public API only.

- **The tool.** `tasks { items: { content, status: "pending" | "in_progress" | "done" }[] }` replaces the whole list each time. It is read-only, so it never asks. Its description is a prompt file. The built-in default config puts it in `tools.core`.
- **The reminder.** At `turn_end`, when the turn made no tool calls and tasks are still open, the extension sends a followUp reminder (prompt file `TASKS-REMINDER.md`), once per turn and never twice in a row.
- **Across a Handoff.** At `session_start` of a session with `started_from`, it reads the earlier session's last `tasks` call and, when tasks were open, appends them as a recorded message.
- **Planning.** The default `SYSTEM.md` gains the planning paragraph: break the work into tasks with the task list before acting, keep it current, and mark each done.
- **The app.** The latest list is pinned above the composer, collapsible, and shown from the record when a session is reopened. The tool card shows the list.

**Blocked by:** 02, 03

**Status:** not started

**Covers stories:** 30–32

- [ ] The fake provider calls `tasks`. The tool is in the first request's definitions, and calls never prompt.
- [ ] A turn ending with open tasks and no tool calls gets one reminder.
- [ ] A session from a Handoff starts with the open tasks message.
- [ ] Playwright: the pinned list updates as calls arrive.

## Comments
