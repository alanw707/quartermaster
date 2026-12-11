# Roadmap: Quartermaster as a daily driver

Decided 2026-12-09, in a grilling session after milestone three.

## The goal

Quartermaster is my daily-driver coding agent. I work in the **desktop app**; `qm` is the engine underneath, small and extensible in the way Pi is. What sets it apart stays the same: every request it sends is recorded, can be rebuilt and verified, and has a cost (ADR-0003). Everything can be inspected, and everything can be configured, down to the system prompt.

## The finish line

Two conditions, both needed:

1. The daily-driver checklist through milestone ten is done. Milestones eleven to fourteen are follow-on improvements, not prerequisites for daily use.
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

Spec: `.scratch/extensible/spec.md`; tickets in `.scratch/extensible/issues/`. Status: built and released as 0.2.0 (2026-12-10); tickets 1 to 11 are done. Ticket 12, the manual check against real providers, is still open. Decided in a grilling session; the paper trail is `.scratch/extensible/grilling.md`.

- **The central rule (ADR-0013):** an extension changes what the model sees only by appending to the record. Each request's messages rebuild from the recorded events, one by one.
- **Extensions:**
  - Loaded with no build step from `~/.quartermaster/extensions/` and `.quartermaster/extensions/`.
  - The API: `registerTool`, `registerCommand`, `on(...)` events, `sendMessage`, and dialogs (`confirm`, `select`, `input`, `notify`) shown by the app.
- **Skills** in the Agent Skills format, which are also slash commands (`/name args`, Pi's argument syntax). There are no separate prompt templates.
- **Tools behind a lookup (ADR-0014):** `tool_search` and `use_tool`. MCP servers start only when used.
- **Typing while the agent works:** Enter steers, delivered after the current batch of tool calls; Ctrl+Enter queues a follow-up.
- **Three built-in extensions:**
  - the task list: always plan first, replacing plan mode;
  - the retrospective, with Improvement Proposals;
  - the MCP bridge.
- **Memory (ADR-0015):** one file per memory, a derived SQLite FTS5 index, a memory index in the system prompt, automatic recall before each message, and `memory_search`/`memory_get`.
- **The smart zone:** Handoffs at 40% of the context window, with auto-continue on. The Handoff carries the working state, and memory the lasting facts (ADR-0002, amended).

## Since milestone five: releases 0.2.1 to 0.4.0

Not a milestone: fixes and features that came out of using the app. All released by 2026-12-11.

- **Reading a session.** Thinking is shown per turn. A finished turn folds to one line with its elapsed time and opens on demand. The task list marks tasks done correctly.
- **Model Switch (ADR-0018).** The composer switches provider, model, thinking level or context window between turns. The switch is recorded as `model_changed` and applies from the next request. This replaces "one model per session" (ADR-0008).
- **The same choice at the start.** The new-session form and the Handoff panel offer the picked model's thinking levels and context windows.
- **Cost across providers.** A session that switched provider lists each provider's part of the total instead of one figure.
- **Safer self-update.** Before the app quits to update, it asks the registry again that the version is `latest` and downloadable; if not, it stays open and says why.
- **Recover and delete (0.4.0, ADR-0019).** A session Quartermaster stopped without ending (a crash, a kill) is continued like an ended one; a tool call that was cut off is marked so. A session can be deleted, which moves its record to a trash folder.
- **Shell commands cannot hang a turn (0.4.0).** A command is stopped at its timeout, and one that leaves a process running no longer blocks. The running turn says what it waits on.
- **Update check on coming back (0.4.0).** The app checks for a new version when its window regains focus after an hour or more.

## Milestone six: Calm Exchange

Added 2026-12-11, from a grilling the same day. The goal: you read the model's message where it is, without chasing it. Work and its output stay a glance away, and the app stays fast in long sessions. Behind that, the larger aim stays: a harness that is aware of its context and efficient with it.

**The Exchange, settled:**
- **Only the Exchange scrolls.** The session header shrinks to one line and stays; the composer and the Task List sit in a fixed footer. The sidebar keeps its own scroll.
- **One movement per message.** When you send, your message moves to the top of the view once. The reply grows beneath it and the page does not move again, even past the bottom edge. A "Jump to latest" button appears while there is more below. Scrolling up to read back is never undone by new output.
- **Tool cards are one line.** Tool, what it worked on, status; a write or edit keeps its "+3 -1". A running command adds a small fixed-height box with its latest lines, gone when it ends. Every card starts closed, a failed one too, marked red with its status. Fixed heights mean nothing below a card shifts.
- **Ctrl+O** shows or hides every card's details in the session; a click still opens one card. Two states only: a Focus view (prompt, one summary line of the tool work, the answer) is the first thing to add if the 30-minute session still has you scrolling past tool work.
- **Exploration is grouped.** Consecutive reads, lists and searches fold into one row, "Explored: a.ts, b.ts, /pattern/", each call expandable inside it. A search that found nothing (exit code 1) is dimmed, not shown as a failure.
- **The footer shows the turn's cost as it runs.** The Working line adds a live token count for the turn beside its time, and a context % meter whose details open in the drawer. The core reports usage only when a turn ends, so it adds an unrecorded per-response event (spec, `.scratch/calm-exchange/spec.md`).
- **The Task List is not pinned.** Each `tasks` card says how far along the list is; the list stays in the Exchange where it was written.
- **Performance budget:** a session of 2,000 entries opens in under a second, scrolling stays smooth, and typing never lags while output streams. Collapsed cards render no contents and off-screen entries are skipped by the browser; list virtualisation only if that misses the budget. Measured by a test.

**What other harnesses do:**
- Claude Code, Codex CLI, opencode, pi, Aider, Cursor, Cline, Amp, Zed and Gemini CLI are researched from primary sources (`.scratch/calm-exchange/research-harnesses.md`).
- An idea is adopted only if it reduces the tokens sent to the model, or the time and attention needed to see what is happening, with a way to measure which. It must keep requests rebuilt from the record (ADR-0003). Being popular is not a reason.
- This milestone takes the interface ideas; the capability ideas became milestone seven, Lean context. The claims the research could not verify stay listed in its file and are not chased: each adopted idea is justified by our own measurement.

**Critique of every view:**
- The impeccable skill (installed by the developer) critiques every view: first the ones this milestone does not rebuild (sidebar, session list, Inspector, settings, providers, suggestions, prompts and dialogs) while the Exchange is rebuilt, then the new Exchange.
- Each critique gives a ranked list. Everything rated high is fixed here, and so is anything under an hour; the rest goes to Later, rank kept.

**Done when:**
- In a real 30-minute session you scroll by hand only to read back.
- The performance budget is met by test.
- Every high-rated critique item is closed.
- Each adopted research idea has its measurement recorded.

## Milestone seven: Lean context

Added 2026-12-11 from the research into other harnesses (`.scratch/calm-exchange/research-harnesses.md`). Fewer tokens sent per request, in this order. It comes before Chief and workers because workers multiply every context cost.

1. **Output over the cap goes to a file.** The model gets its path and a short preview, not a cut-off blob; a failed command gets its head and tail (Claude Code, opencode, pi).
2. **Head and tail lines on the shell call.** The model asks for the slice it needs; the developer still sees the full output live (Zed).
3. **A command that reaches its timeout moves to the background**, and the model polls it, instead of losing it (Claude Code, opencode, Codex).
4. **A large file read with no range returns an outline** of its symbols with line numbers (Zed).
5. **Old tool outputs are masked** once the context fills, newest kept (Gemini). Needs an ADR: what is sent stops being everything recorded, though it is still rebuilt from the record by a fixed rule (ADR-0003).
6. **The Inspector says why the prompt cache missed**, naming the likely cause of each miss (Claude Code).

Each is measured by the tokens it saves on a recorded session replayed before and after.

## Milestone eight: Checkpoints and workspace isolation

Before two agents can write at once, I need to know whose changes I am looking at and be able to undo one agent's work without losing anyone else's.

- Show the branch, worktree and active sessions for each project. Offer a separate Git worktree and branch for each writing session. Flag changes to HEAD or files since the agent read them.
- Checkpoint the starting state, including uncommitted work, and each turn's changes independently of commits. Show a diff by file and hunk before restoring a file or a turn. Keep checkpoints available after a crash.
- Never silently overwrite a later edit. When ownership is ambiguous, show the conflict and leave the file alone until the developer decides.

**Done when:** two sessions edit the same project while the developer makes an overlapping change. After a restart, restoring one session preserves the other session's work and the developer's edits, or stops at a visible conflict. Test both paths.

## Milestone nine: Verification and evaluations

A model saying it is done and the harness verifying its work are two different things.

- Let a project name its checks (typecheck, tests, build) and acceptance criteria. Run commands under the existing permission rules. Show the command, result and evidence in the app and session record.
- Compare with the starting state. Distinguish new and pre-existing failures, skipped or missing checks, timeouts and results made stale by later edits. Only mark the change verified when all required checks pass on the current state.
- Build a repeatable evaluation suite from coding tasks at fixed revisions, each in a clean workspace. Record model, settings, harness version and trial count. Compare completion rate, regressions, false completion claims, human interventions, elapsed time, tokens and cost per successful task. Keep notional and billed costs separate.

**Done when:** a fixture with an existing failure, a regression and an edit after a passing check reports each correctly. A baseline and a candidate can run the same suite and produce a comparison linked to the underlying records.

## Milestone ten: Chief and workers

Moved after workspace isolation and verification: parallel work should be reversible and independently checked before it is integrated.

- A **Chief** (the session the user talks to) can delegate a job to a **Worker**: a session of its own, with its own record, model and cost, that does the job, returns a report and ends (GLOSSARY.md).
- Model routing: each worker can run on a different model and provider than its chief. A session can also switch its own model between turns (ADR-0018); workers are for running parts of one piece of work on different models at the same time, each with its own record and cost.
- A worker's brief reuses the Handoff mechanism (ADR-0002).
- Cost is reported per session and per **Session Tree** (a chief and every worker under it). The app shows the tree and lets you open any worker's session and Inspector.
- Every worker request is recorded and verifiable like any other (ADR-0003).
- Delegate only separable work. Reuse the Handoff for each brief: objective, acceptance criteria, dependencies, permitted tools, files in scope, time and token limits. Give writing workers isolated worktrees.
- Each worker returns a diff, verification evidence and unresolved questions. The Chief surfaces conflicts, asks before integrating changes and verifies the combined result.

**Done when:** two workers complete independent parts of a feature, a third can be cancelled without losing work, and the developer can inspect the combined diff, checks and total cost before accepting it.

## Milestone eleven: Semantic code intelligence

Start with TypeScript. Use language services for definitions, references, diagnostics and safe renames. Fall back to text search when a language service is unavailable. Add languages based on real project demand.

**Done when:** a cross-file rename passes the project's checks, and the evaluation suite compares tokens, time and correctness against text search alone.

## Milestone twelve: Model routing and budgets

Let the developer choose models for exploration, implementation and review, or pin one model. Make fallback providers opt-in. Record why a model changed, and apply limits across the whole Session Tree, not separately to every worker.

**Done when:** a simulated rate limit uses only an approved fallback, and reaching a budget pauses new requests across the tree. Unknown prices are shown as unknown, not zero.

## Milestone thirteen: Project memory and reusable workflows

Extend Memory with source sessions, approval and last verification. Surface stale or conflicting decisions. Build workflows from explicit stages, checks and approval gates; a Skill supplies instructions, not permission to bypass a gate.

**Done when:** a feature workflow resumes after a Handoff with its pending approval intact, and the developer can trace and correct an outdated project decision.

## Milestone fourteen: Browser integration and visual verification

Let a session exercise a local app in an isolated browser, capture screenshots and console errors, and attach evidence to acceptance criteria. Keep browser actions within the developer-approved scope.

**Done when:** a repeatable UI task catches a broken interaction and a layout regression, shows the evidence, and passes after the fixes.

## After every major milestone: The week

Use the desktop app for a full week of real work. Record each time I need another harness, intervene manually or undo an agent mistake. Turn repeatable failures into regression tests or evaluation tasks. Fix blockers and repeat until a week passes without falling back to another harness.

## Kept as they are

- The tool set is fixed when a session starts (ADR-0006). A Model Switch changes the model, not the tools.
- No compaction; Handoffs instead (ADR-0002). Memory complements the Handoff, never replaces it.
- Windows only.

## Later

Images in messages, macOS and Linux, code signing, the auto-updater for installer (setup exe) installs, the session-record search in the SQLite index, embeddings and graph links for memory, Code Mode for tools (the model writes a script against typed tool APIs; ADR-0016). (Self-update for npm installs ships with milestone five's release, 0.2.0.)

## How it is built

The same workflow as milestones two and three:
1. A spec, then thin tickets.
2. Each ticket in its own session and worktree, merged into the milestone branch.
3. A manual check against real providers as the last ticket.

**New:** after each merged ticket the app is rebuilt and reinstalled, so I can use it as it grows.
