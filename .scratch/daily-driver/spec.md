# Milestone four: Daily driver

Status: done (2026-12-10); tickets 01–13 done, except logging out of and back in to the real Copilot and Codex accounts, left for the developer (ticket 13)

Labels: ready-for-agent

## Problem Statement

Quartermaster records everything a session sends and what it costs, and the app shows it well. But I cannot do a day's work in it.

- **The model knows nothing about my project.** No `AGENTS.md` is loaded, and the system prompt is one hard-coded line.
- **The model cannot search without asking.** It has no search tools, so it shells out for everything, and every shell call asks me first.
- **The conversation is hard to read.** It is raw text: no markdown, tool calls as JSON, edits without diffs.
- **Sessions are awkward to manage.**
  - I cannot continue yesterday's session.
  - I cannot keep several sessions open side by side.
  - I type folder paths by hand.
  - I go to a terminal to log in.
- **I cannot change what the model reads**, and the calls Quartermaster makes besides model requests (logins, token refreshes, model listings) cannot be seen at all.

## Solution

The app becomes the place I work.

- **The engine (`qm`)** gives the model my project's instructions and a real system prompt. It adds read-only search tools, and it lets me continue an ended session.
- **Configuration.** Every text the model reads is a file I can override, per user or per project. Every setting is layered: defaults, then user, then project. Every folder is trusted: a project's files always apply, and each session shows which ones did.
- **Inspection.** Every model request stays recorded and verifiable, and a network log records every other provider call with its secrets masked.
- **Permissions.** Rules that always allow a tool or command in a project, and a recorded yolo switch, cut the prompts down.
- **The app** is rebuilt on Preact in three panes:
  - **The sessions sidebar** shows live status and has tabs.
  - **The conversation** renders markdown and shows tool calls as cards with diffs.
  - **A drawer** holds the existing analysis views.
- **New screens:** logins (Providers), settings and prompts (Settings), and the network log.

See `.scratch/roadmap.md` for where this sits: milestone five adds extensions, skills and steering, and milestone six is a week of real work.

## User Stories

### Context the model gets

1. As a developer, I want `AGENTS.md` loaded into the system prompt from the folders below, so that the model follows my project's instructions:
   - `~/.quartermaster/`;
   - each folder from the filesystem root down to the session's folder, outermost first.
2. As a developer, I want `CLAUDE.md` used in a folder that has no `AGENTS.md`, so that projects already set up for Claude Code work unchanged.
3. As a developer, I want the system prompt to state the OS, the shell the shell tool uses, the session's folder, today's date and the git branch (when there is one), so that the model does not have to ask or guess.
4. As a developer, I want each instruction file shown with its path in the Inspector's system-prompt part, so that I can see where every line of the prompt came from.

### Everything configurable

5. As a developer, I want every text the model reads to come from a file, so that nothing it reads is hard-coded:
   - the system prompt;
   - the Handoff drafting instruction;
   - the rule-built Handoff template;
   - each tool's description.
6. As a developer, I want the built-in versions of those files shipped with Quartermaster, so that I can read them and copy one to change it.
7. As a developer, I want a file of the same name in `~/.quartermaster/prompts/` to replace a built-in one, and one in `.quartermaster/prompts/` to replace it for one project, so that I can tune prompts globally or per project.
8. As a developer, I want `APPEND_SYSTEM.md` (user or project) added to the end of the system prompt, so that I can add to it without copying the whole default.
9. As a developer, I want settings layered: built-in defaults, then `~/.quartermaster/config.json`, then `.quartermaster/config.json`, the later winning. That covers the default provider and model, permission level, shell, tools on or off, warnings and Handoff settings. Then I can set things once and override them per project.
10. As a developer, I want a session's prompt texts and settings fixed when it starts and written into its record, so that changing a file never changes a running session and every request still rebuilds from the record alone.
11. As a developer, I want the Handoff drafting turn to record which instruction file (and its content) it used, so that the instruction version is still traceable now that the instruction can be changed.

### Project files

12. As a developer, I want a project's `.quartermaster/` files (config, prompts, permission rules) always used, with no trust prompt, so that working in any folder or repository never stops to ask. Every folder is trusted (decided 2026-12-09).
13. As a developer, I want each session's record to list the project files that applied to it, and the session's header to show when any did, so that a project's effect on a session is always visible even without a gate.
14. As a developer, I want `AGENTS.md` and `CLAUDE.md` loaded the same way, so that the instruction files projects already have just work.
15. As a developer, I want Settings to mark every value, prompt and rule that comes from the project, so that a repository's changes to my setup are easy to spot and undo.

### Tools

16. As a developer, I want `grep`, `find` and `ls` tools that only read inside the session's folder and never ask permission, so that the model can explore a project without prompting me.
    - `grep`: search file contents by pattern.
    - `find`: find files by glob.
    - `ls`: list a folder.
17. As a developer, I want their output capped like other tools' and `.gitignore` respected, so that a search cannot flood the context.
18. As a developer, I want to choose PowerShell or Git Bash for the shell tool in settings, so that the model uses the shell I use.
19. As a developer, I want to turn any built-in tool off in settings, so that I control what the model can do.

### Permissions

20. As a developer, I want to answer a permission prompt with "always allow", so that I am not asked again for the same thing in this project. It applies to a tool, or for the shell tool to a command prefix (e.g. `bun test`).
21. As a developer, I want those rules kept in `.quartermaster/permissions.json` and listed and removable in Settings, so that I can see and undo them.
22. As a developer, I want a per-session "allow everything" (yolo) switch, shown in the session's header and recorded in its record, so that I can let a session run in a throwaway folder and it is never a surprise later.
23. As a developer, I want each permission decision recorded with how it was made (asked, rule, yolo, read-only tool), so that the record says why a call ran.

### Everything inspectable

24. As a developer, I want every model request to stay recorded and verifiable, as it is now, including all new features' requests.
25. As a developer, I want every other call to a provider recorded in a network log, with method, address, status, timing and size, and tokens, keys and codes masked before writing. That covers logins, token refreshes, Copilot's token exchange and model listings. Then nothing leaves my machine unseen.
26. As a developer, I want the network log viewable in the app and kept under `~/.quartermaster/`, so that I can check what was called and when.

### Continuing a session

27. As a developer, I want to continue a session that ended by exit, end or a closed window, so that I can pick up yesterday's work where it stopped. New turns are appended to the same record, with the same model, prompt and tools.
28. As a developer, I want a session that ended in a Handoff to offer its Handoff instead of continuing, so that a Session Chain stays a chain.
29. As a developer, I want the continuation marked in the record (`session_resumed`) and in the Exchange, so that I can see where the break was.
30. As a developer, I want `qm run --continue <session>` on the command line too, so that the engine has the operation and the CLI can use it.

### The app: layout and sessions

31. As a developer, I want three panes, so that analysis is one click away without taking room from the chat:
    - a sessions sidebar;
    - the conversation;
    - a drawer I can toggle, with tabs for Cost, Context, Inspector and Handoff of the current session.
32. As a developer, I want the sidebar to list sessions grouped by folder, with live status (running, waiting for permission, ended) that updates itself, so that I can see at a glance which session needs me.
33. As a developer, I want several sessions open as tabs whose streams stay connected when I switch, so that I can work in two projects at once.
34. As a developer, I want a folder picker (the system dialog) and a list of recent folders when starting a session, so that I never type a path.
35. As a developer, I want the default provider and model from settings preselected when starting a session.

### The app: the conversation

36. As a developer, I want replies rendered as markdown with syntax-highlighted code blocks.
37. As a developer, I want each tool call shown as a card, collapsible, with its full output a click away:
    - `edit` and `write` with the file and a diff;
    - `shell` with the command, exit code and output;
    - `read`, `grep`, `find` and `ls` with what they looked at.
38. As a developer, I want permission prompts to show a diff for `edit` and `write`, not the whole old and new text.
39. As a developer, I want a multi-line composer, so that I can write longer messages: Enter sends, Shift+Enter adds a new line.
40. As a developer, I want `@` to complete file paths in the session's folder, so that I can point the model at files quickly. The mention is sent as the path text.
41. As a developer, I want ↑ to bring back my earlier messages in this session.
42. As a developer, I want slash commands in the composer, with completion (`/handoff`, `/end` to start; more come in milestone five).

### The app: logins and settings

43. As a developer, I want a Providers screen showing each provider's login state, with login and logout, so that I never need a terminal:
    - Copilot: shows the device code and address;
    - Codex: opens the browser and waits for the callback;
    - Anthropic: takes a pasted key.
44. As a developer, I want a Settings screen that edits the same config files, showing for each setting the value in effect and where it came from (default, user, project), so that hand-editing and the screen never disagree.
45. As a developer, I want a Prompts tab showing the exact system prompt and tool definitions a new session in a chosen folder would get, each part labelled with its source file, so that I can check a change before it costs a session.
46. As a developer, I want "always allow" rules, user and project, listed in Settings and removable there.

### Seeing it grow

47. As a developer, I want the app rebuilt and reinstalled after each merged ticket, so that I can use it as it grows.

## Implementation Decisions

- **Prompt files.**
  - Built-in defaults live in `prompts/` in the repository and are bundled into `qm.exe`, like `prices/`.
  - Names: `SYSTEM.md`, `HANDOFF.md` (drafting instruction), `HANDOFF-RULES.md` (rule-built template) and `tools/<name>.md` (tool descriptions; parameter descriptions stay in code).
  - One function resolves a name to `{ text, source }`, checking in order:
    1. the project;
    2. the user;
    3. the built-in default.
  - `SYSTEM.md` may use a few placeholders for the environment facts (`{{os}}`, `{{shell}}`, `{{cwd}}`, `{{date}}`, `{{gitBranch}}`) and `{{instructions}}` for the loaded `AGENTS.md` files.
- **The record.**
  - The system prompt and tool definitions are already stored as content-addressed blocks in the record (ADR-0003), so changed prompt files never break an old session's verification.
  - `session_start` additionally records the sources: each prompt file's path or `builtin`, and each instruction file's path.
  - The drafting instruction's `instructionVersion` becomes its source plus a hash of its text.
- **Config.**
  - One loader merges defaults, user and project into a settings object and keeps the source of each value.
  - It is the only reader of `config.json`. `warnings` and `handoff` move onto it.
  - Unknown keys are kept and reported, not dropped.
- **Project files.** No trust gate: every folder is trusted, by the user's decision. `.quartermaster/` is read whenever it exists. Its effect is made visible instead: `session_start` lists every project file used (story 13).
- **Tools.**
  - `grep`, `find` and `ls` are implemented in TypeScript with no external binaries. They confine paths to the session's folder, respect `.gitignore`, and cap output with the existing cap.
  - They are `readOnly` in the permission check, as `read` is.
  - The shell tool takes the shell from settings (`powershell` or `bash`, with Git Bash found from Git for Windows).
- **Permissions.**
  - Rules: `{ tool, prefix? }`. A shell rule matches when the command starts with the prefix at a word boundary.
  - The permission level gains `yolo`.
  - `permission_decision` events carry `how`: `asked`, `rule`, `yolo` or `read_only`.
- **Network log.**
  - Every non-model provider call goes through one wrapper around `fetch`, used by `copilot`, `codex`, `gateway` (listings) and login code.
  - It appends JSONL to `~/.quartermaster/network.jsonl`: time, method, URL without query secrets, status, duration and bytes.
  - Headers and bodies are never written. Query parameters named like `code`, `token` or `key` are masked.
  - Model requests are not duplicated there; they are in session records.
- **Continuing.**
  - The core reopens a record whose last event is `session_end` with a reason other than `handoff`. It rebuilds the conversation from the record, appends `session_resumed` and runs on with the recorded model, prompt and tools.
  - The provider connection is made fresh. The record is never rewritten (ADR-0003).
  - Exposed as `qm run --continue` and a `qm serve` route.
- **`qm serve` additions.**
  - A session-list event stream for the sidebar's live status.
  - File completion for `@`.
  - Login flows: Copilot device code; Codex sign-in, whose callback is served by the core; Anthropic key.
  - Config read and write, with sources.
  - The prompt preview.
  - Permission rules.
  - The network log.
  - All under the existing token and Host/Origin checks (ADR-0010).
- **The app.**
  - Preact with `@preact/signals`, bundled by the existing `bundle-ui` macro (Bun handles JSX).
  - One state module holds open sessions and their streams. A tab's stream stays open while the tab is open.
  - Markdown via a small parser with HTML disabled, plus a highlighter loaded for the languages that appear. Diffs via a line-diff library.
  - The folder picker uses Tauri's dialog plugin, with a text box fallback when the page is opened in a browser.
- **ADRs.**
  - New: one for prompt files and layered config, recording that nothing the model reads is hard-coded and a session's texts are fixed at start. It also records that every folder is trusted, and why.
  - ADR-0006 (fixed tool set) is unchanged: the set is still fixed per session.

## Testing Decisions

- **Seams.** The existing ones:
  - `qm run` driven over pipes;
  - `qm serve` over HTTP;
  - the page through Playwright against `qm serve` with fake providers.

  Tests check behaviour at those seams, not internals.
- **Prompt files and config.** Tests run in a temporary `QM_HOME` and project folder: overrides at each layer, sources reported, project files always applied and listed in `session_start`, and a session's first request (as the fake provider received it) containing exactly the expected prompt and tool definitions.
- **Record checks.** Every new feature's requests rebuild and verify; tests call the existing verify path on the records they make.
- **Network log.** Run a login and a model listing against the fake providers, and check the log has the calls and no token, key or code from the fakes.
- **Tools.** Fixture folders with a `.gitignore`, nested files, and a path escaping the folder.
- **Continuing.** A session ended, continued over `qm run --continue` and over `qm serve`. Then the continued request's prefix equals the original's (so the cache still applies), both parts verify, and a Handoff-ended session refuses.
- **The app.** The existing Playwright page tests carry over to the Preact page first, unchanged where the behaviour is unchanged. New ones cover:
  - the sidebar's live status;
  - two tabs streaming at once;
  - a tool card's diff;
  - a permission prompt's "always allow";
  - the Providers screen against the fake login servers;
  - Settings writing a file and showing its source.
- **Manual check.** The last ticket checks real Copilot and Codex, plus the installed app clicked through (Playwright attached to the window's WebView2, as in milestone three).

## Out of Scope

- **Milestone five:** extensions, skills, prompt templates, steering and follow-ups, MCP, plan mode.
- **Unchanged:** switching model mid-session (ADR-0008), and compaction (ADR-0002).
- **Later:**
  - images in messages;
  - macOS and Linux;
  - code signing and an auto-updater;
  - the SQLite index and search;
  - themes.
- **Carried over:** the milestone-one manual items (Anthropic run, billing comparisons) and the missing prices.

## Further Notes

- **Origin.** Scope decided in a grilling session on 2026-12-09; the roadmap is `.scratch/roadmap.md`.
- **Tickets** (approved 2026-12-09):

  | # | Ticket | Blocked by | Stories |
  | --- | --- | --- | --- |
  | 01 | Layered config and project files (core, `qm run`) | none | 9, 12–14 |
  | 02 | Prompt files and project context | 01 | 1–8, 10, 11 |
  | 03 | Search tools, the shell setting, tools on/off | 01 | 16–19 |
  | 04 | Always-allow rules and yolo | 01 | 20–23 |
  | 05 | The network log | none | 25, 26 (core) |
  | 06 | Continuing an ended session (core, `qm run`, `qm serve`) | none | 27–30 |
  | 07 | The page on Preact, behaviour unchanged | none | (groundwork) |
  | 08 | Three panes, sidebar with live status, tabs, folder picker | 07 | 31–35, 27 (app) |
  | 09 | Markdown, tool cards and diffs | 07 | 36–38 |
  | 10 | The composer: multi-line, `@file`, history, slash commands | 08 | 39–42 |
  | 11 | Providers screen: logins in the app | 05, 08 | 43 |
  | 12 | Settings screen: sources, Prompts tab, rules, network log | 02, 03, 04, 05, 08 | 15, 21, 26, 44–46 |
  | 13 | Manual check against real providers, installed app clicked through | all | 24, 47 |

- **After each merged ticket,** `bun run build:app` runs and the installer is run, so the installed app is always the latest milestone branch.
