# Roadmap: Quartermaster as a daily driver

Decided 2026-12-09, in a grilling session after milestone three.

## The goal

Quartermaster is my daily-driver coding agent. I work in the **desktop app**; `qm` is the engine underneath, small and extensible in the way Pi is. What sets it apart stays the same: every request it sends is recorded, can be rebuilt and verified, and has a cost (ADR-0003). Everything can be inspected, and everything can be configured, down to the system prompt.

## The finish line

Two conditions, both needed:

1. Every item on the checklist below is done.
2. I do a full week of real work in the app without falling back to another harness.

The milestones so far were each written from a problem (seeing what was sent and what it cost, reading it comfortably, running into the context limit). None said what a usable product needs, so "all tickets done" never meant "I can use it". This file is that definition.

## Milestones one to three (done)

| # | Milestone | Spec |
| --- | --- | --- |
| 1 | Command-line core: providers (Anthropic, Copilot, Codex), logins, four tools with permissions, the session record, per-turn cost | `.scratch/core-cli/spec.md` |
| 2 | The desktop app (Tauri over `qm serve`), the Inspector, the context usage report, repricing, suggestions | `.scratch/desktop-app/spec.md` |
| 3 | Handoffs and Session Chains | `.scratch/handoffs/spec.md` |

## Milestone four: Daily driver

Spec: `.scratch/daily-driver/spec.md`. Status: done (2026-12-10), merged into main by PR #3 (daa9558).

- **Context.** `AGENTS.md` (with `CLAUDE.md` as a fallback) loaded from the user folder, the project and its parents. The system prompt states the OS, shell, folder, date and git branch.
- **Tools.** `grep`, `find` and `ls` built in. They only read, so they never ask.
- **Everything configurable.**
  - Every text the model reads is a file that can be overridden per user or per project: the system prompt, `APPEND_SYSTEM.md`, the Handoff instruction and template, and each tool's description.
  - Settings are layered: defaults, then `~/.quartermaster/config.json`, then `.quartermaster/config.json`.
  - A Settings screen edits those same files and shows each value's source. Its Prompts tab shows the exact prompt a new session would get.
  - A session's prompt and settings are fixed when it starts and are in its record.
- **Everything inspectable.** Model requests stay recorded and verifiable. A network log adds every other provider call (logins, token refresh, model listings), with secrets masked.
- **App.**
  - Built on Preact with signals.
  - Three panes: sessions sidebar | conversation | a drawer with Cost, Context, Inspector and Handoff.
  - Markdown with highlighted code. Tool calls shown as cards, with diffs for edits, also in permission prompts.
- **Sessions.**
  - Tabs over live sessions, and status in the sidebar that updates itself.
  - A folder picker with recent folders.
  - Continuing an ended session by appending to its record. A session that ended in a Handoff goes on through its Handoff instead.
- **Permissions.**
  - "Always allow" rules per project.
  - A per-session yolo switch, shown and recorded.
  - Every folder is trusted: project files (`.quartermaster/`) always apply, and each session records which ones did.
- **Logins in the app.** A Providers screen for Copilot, Codex and Anthropic.
- **Composer.** Multi-line (Enter sends, Shift+Enter adds a new line), `@file` completion, ↑ history, slash commands.
- **Shell.** PowerShell by default; Git Bash by setting.

## Milestone five: Extensible

- An extension API shaped like a subset of Pi's:
  - A default-exported factory loaded without a build step from `~/.quartermaster/extensions/` and `.quartermaster/extensions/`.
  - `registerTool`, `registerCommand`, and `on(...)` events.
  - Simple dialogs (`confirm`, `select`, `input`, `notify`) shown by the app.
- A new ADR: **an extension never changes what the model sees without it going into the record.**
- Skills in the Agent Skills format (`SKILL.md`), from `~/.quartermaster/skills/` and `.agents/skills/`. Prompt templates as slash commands, in Pi's format.
- Typing while the agent works: Enter steers (delivered after the current tool call), Ctrl+Enter queues a follow-up. `pi-agent-core` already has both queues.
- Two proof extensions: plan mode, and an MCP bridge.

## Milestone six: Chief and workers

Added 2026-12-10. To be grilled into a spec once milestone five is merged.

- A **Chief** (the session the user talks to) can delegate a job to a **Worker**: a session of its own, with its own record, model and cost, that does the job, returns a report and ends (GLOSSARY.md).
- Model routing: each worker can run on a different model and provider than its chief. That is the way to mix models within one piece of work, since a session keeps one model (ADR-0008).
- A worker's brief reuses the Handoff mechanism (ADR-0002).
- Cost is reported per session and per **Session Tree** (a chief and every worker under it). The app shows the tree and lets you open any worker's session and Inspector.
- Every worker request is recorded and verifiable like any other (ADR-0003).

## Milestone seven: The week

A week of real work in the app, with each friction noted and fixed as it comes up. Done when the week passes without falling back to another harness.

## Kept as they are

- One model per session; switching goes through a Handoff (ADR-0008).
- No compaction; Handoffs instead (ADR-0002).
- Windows only.

## Later

Images in messages, macOS and Linux, code signing and an auto-updater, the SQLite index and search. (Memory and improvement proposals moved into milestone five's spec; chief and workers became milestone six.)

## How it is built

The same workflow as milestones two and three:
1. A spec, then thin tickets.
2. Each ticket in its own session and worktree, merged into the milestone branch.
3. A manual check against real providers as the last ticket.

**New:** after each merged ticket the app is rebuilt and reinstalled, so I can use it as it grows.
