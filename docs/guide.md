# Quartermaster user guide

[Project overview](../README.md) · [Install and update](install.md) · [Build from source](#build-from-source) · [Tests](#tests)

## Command center

The desktop opens in **Command center**. Start a conversation and choose a home folder. Quartermaster can assign work to specialists and ask permission to contact your other sessions. Use **Focus** to hide the work panel and **Sessions** to return to individual conversations.

Open **Workspace** to preview files or inspect changes by job. Links in chat open beside the conversation. Standalone HTML previews are static. For interactive prototypes, enter the local server address in Preview.

![Command center showing two example projects and six workers](images/command-center.png)

- **Steer** changes direction during a turn. **Queue** waits until the current turn finishes.
- Ask **What's running?**, **What's waiting on me?** or **How many tokens did I use today?** in Command center. **Show here** uses the dashboard records across projects and leaves running work alone. Daily usage covers recorded turns, including cache reads. Costs stay separate by provider and unit. Attachments and queued instructions go to the model.
- **Hand off now** starts a fresh session in the same conversation while the lead is waiting for jobs. You can send another message immediately. The new lead gets a summary and the job reports as they arrive. Earlier messages stay visible. Finish any queued messages first. In the session menu, **Hand off after jobs finish** waits and includes all results in the summary.
- Open a job to see progress, send a correction or stop just that job. **See every step** opens the detailed session. Use **All work** to find older jobs.
- Review proposed changes before accepting. Check overlapping files and any failed checks. **Undo job changes** previews what can be restored without overwriting later edits.
- **Focus** hides the side panels. **Voice** uses a local English voice when available and starts off. **Sessions** returns to your usual workspace.
- **Tokens today** covers every project. **Agent usage** shows the last 30 days. Quartermaster lead requests, tokens and costs appear separately from worker results. Lead usage counts recorded turns in the period, including handoffs. Worker rows cover jobs started in the period. Use `qm agents` for the local report, `--days 7` for a week or `--all` for the whole history.

For small changes an ordinary session can be faster and cheaper. In [24 matched runs](../.scratch/agent-team/astra-command-center.md), both modes passed every file check. The team used 79% more tokens overall. Choose a team when separate work or a second opinion is worth that cost.

Customize routing guidance with `.quartermaster/prompts/LEAD.md` in a project or your home folder. This changes instructions only. It cannot grant the lead editing tools or change its allowed specialists.

| Task | Guide |
| --- | --- |
| Get started | [Install](#install) · [Providers and login](#providers-and-login) · [Settings](#settings) |
| Work in a project | [Desktop workspace](#desktop-workspace) · [Workflows and workers](#workflows-goals-and-workers-in-the-desktop-app) · [Skills](#skills) |
| Manage context | [Handoffs](#handoffs) · [Masking](#masking-old-tool-outputs) · [Summaries](#history-summaries-an-experiment) · [Spending controls](#context-and-spending-controls) |
| Review changes | [Checks](#check-work-before-accepting-it) · [Visual checks](#visual-checks) · [Screenshots](#attach-a-screenshot-in-chat) |

## Install

On Windows x64 with Node 18 or later:

```powershell
npx @alanw707/quartermaster@latest        # open the desktop app once, without installing
npm install -g @alanw707/quartermaster    # keep it: adds `quartermaster` (the app) and `qm` (the command line)
```

Nothing else is needed: no Rust, Bun or build tools. Then sign in from the app's **Providers** view, or with `qm login <provider>` (see [Providers and login](#providers-and-login)).

- **Update:** a global npm install updates itself. When a new version is out, the app shows **Restart to update**, which never interrupts a running session unasked. From a terminal, run `qm update`. See [Update](install.md#update).
- **Uninstall:** `npm uninstall -g @alanw707/quartermaster`. Your sessions and logins stay in `%USERPROFILE%\.quartermaster`; delete that folder to remove them too.
- **Delete a session:** in the app, point at it in the sidebar and choose **Delete**, or run `qm sessions delete <session>`. Its record moves to `%USERPROFILE%\.quartermaster\trash\sessions`. Moving to Trash does not free disk space. The app asks before stopping an active session. When deleting a chief, you can include its worker sessions. Removing a folder moves session records and their workers to Trash and leaves project files in place.
- **Review storage:** open **Storage & maintenance** for session sizes by folder, a 90-day review filter and **Measure worktree sizes**. Build and dependency paths may contain unique files. These logical sizes are not guaranteed savings. The sidebar age filter does not delete records.
- **Empty Trash:** In Storage & maintenance, choose **Empty Trash…**, review all session IDs and counts, then type `EMPTY` and confirm. Filters do not limit deletion. Records, saved drafts and stored outputs in session Trash are permanently removed, not project files, live sessions, worktrees or shared checkpoints. This cannot be undone. If interrupted, review what remains before retrying. Unknown files, links or conflicting live copies block deletion.
- **Recover deleted sessions:** under **Trash**, choose **Preview restore**, review the linked Handoffs, workers and warnings, then **Restore linked sessions**. Recovery needs temporary space for an independent copy and a live sessions volume supporting hard links. It does not change project files or recreate missing checkpoints. Missing links, unreadable records, destination conflicts or selections over 256 sessions block recovery. If interrupted, preserve both locations and move conflicting live copies aside before previewing again. Do not clear Trash or remove locks while a process is running.
- **Without npm:** the installer and a portable zip are on the [Releases page](https://github.com/alanw707/quartermaster/releases).

[docs/install.md](install.md) covers every route, proxies and what to check when something fails.

## Build from source

Building needs [Bun](https://bun.sh) 1.4 or later and git. Running the result needs neither.

```
bun install
bun run build
```

This writes one file, `dist/qm.exe` (including the Bun runtime). `qm --version` prints the version and the commit it was built from; a build from a working tree with uncommitted changes is marked `-dirty`.

To use a build of your own, copy `qm.exe` to any folder on the target Windows machine and add that folder to `PATH`. There is nothing else to install. Credentials and session records are kept under `%USERPROFILE%\.quartermaster` (set `QM_HOME` to move them).

## Providers and login

`qm run --provider <name> --model <id>` starts a session in the current folder. There are three providers. `qm help` lists every command.

| Provider | Log in | Models | Cost shown as |
| --- | --- | --- | --- |
| `anthropic` (the Anthropic API) | `qm login anthropic`, then paste an API key | any Anthropic model id | US dollars, billed per token |
| `copilot` (GitHub Copilot) | `qm login copilot [--enterprise <domain>]`: enter the printed code at the printed GitHub address | `qm models` (or `qm models copilot`), read from Copilot's own listing | AI Credits and the same cost in dollars, billed per token |
| `codex` (OpenAI's Codex models, through your ChatGPT plan) | `qm login codex`: sign in with ChatGPT in the browser | `qm models codex`, read from the Codex backend's own listing for your account (it also sets each model's context limit) | notional dollars, labelled `notional` |

`qm logout <provider>` removes the stored login. Logins are kept in `credentials.json` under the Quartermaster home folder, never in a session record.

**Copilot** is reached through its endpoint with the client id and editor headers of VS Code's Copilot Chat, as other third-party tools do (ADR-0004). GitHub has not approved Quartermaster for this.

**Codex.** `qm login codex` prints a sign-in address and opens it in your browser. After you sign in, the browser comes back to `http://localhost:1455/auth/callback`, which qm listens on, and the login is stored. If the browser cannot reach that address (qm runs on another machine, or port 1455 is taken), copy the address the browser ended on, or just its code, paste it at the prompt and press Enter. The access token is renewed with the stored refresh token when it nears expiry. Quartermaster records the request body locally for inspection and verification. The Codex backend uses HTTPS by default. Usage under a ChatGPT plan is not billed per token, so each turn's cost is a notional figure from OpenAI's per-token prices (`prices/codex.json`), shown as `$0.005575 (codex, USD, notional)` and never added to real cost in the session line, `qm sessions` or `qm cost`.

> **Caveat (ADR-0007).** qm signs in to ChatGPT as the Codex command line does, with the Codex command line's own OAuth client id, and calls the same backend it uses. OpenAI runs a "Sign in with ChatGPT" programme for third-party tools, but Quartermaster is not an approved partner. OpenAI can stop this at any time, by changing the client id's rules or the backend's checks. Check provider availability before relying on this integration.

For tests, every provider address can be redirected: `QM_ANTHROPIC_BASE_URL`; `QM_GITHUB_BASE_URL`, `QM_GITHUB_API_BASE_URL`, `QM_COPILOT_BASE_URL`; `QM_OPENAI_AUTH_BASE_URL`, `QM_CODEX_BASE_URL` and `QM_CODEX_CALLBACK_PORT` (0 picks a free port). `QM_NO_BROWSER` stops `qm login codex` from opening a browser.

## Settings

Settings come in three layers, the later winning key by key: the built-in defaults, then `config.json` in the Quartermaster folder (`~/.quartermaster`, or `QM_HOME`), then `.quartermaster/config.json` in the session's folder. Nested objects merge, so a project can change one Handoff setting and keep your others; any other value replaces the one before it whole.

```json
{ "provider": "anthropic", "model": "claude-sonnet-4-5", "permissionLevel": "yolo",
  "shell": "powershell",
  "tools": { "read": true, "write": true, "edit": true, "shell": true, "grep": true, "find": true, "ls": true, "web_search": true, "core": [], "lookup": [] },
  "search": { "gitignore": true },
  "warnings": { "turnCost": { "USD": 0.5, "credits": 50 }, "contextShare": 0.8 },
  "contextCap": 0.9,
  "handoff": { "contextShare": 0.5, "autoContinue": true, "autoContinueLimit": 10 } }
```

`contextCap` is the share of the model's context limit that the context shares are measured against: `handoff.contextShare`, `warnings.contextShare` and `masking.contextShare`. At 0.9 on a 200,000-token model the cap is 180,000 tokens, so a Handoff at 0.5 comes at 90,000. Set it to 1 to measure against the whole limit. The limit shown in the app and in the record stays the model's own.

`qm run` uses `provider`, `model` and `permissionLevel` when their flags are left out; a flag always wins, and a provider named by flag does not take another provider's default model. `qm config` prints every setting a session in the current folder would get, with its source (`default`, `user` or `project`). `shell` is `powershell` (PowerShell 7 when installed, else Windows PowerShell) or `bash` (Git Bash, found through Git for Windows; set `QM_GIT_BASH` to its `bash.exe` if it is somewhere unusual). `tools` turns any built-in tool off; the set is fixed when a session starts. Extension tools are not sent to the model in full: they sit behind a lookup, which the model searches with `tool_search` and calls through `use_tool` (ADR-0014), and permissions apply to the tool `use_tool` calls, by its own name. `tools.core` lists tools to send in full instead, and `tools.lookup` built-in tools to put behind the lookup. The search tools `grep`, `find` and `ls` stay within authorized roots by default. A desktop Quartermaster lead can request a one-time external `ls`. Search tools and skip what `.gitignore` files ignore unless `search.gitignore` is false (`.git` is skipped always). A key Quartermaster does not know is kept and warned about; a file that is not valid JSON is an error naming the file, line and column.

**Project limits.** A project can lower `permissionLevel` but cannot raise it above your user setting (default `yolo`), enable `retro.autoApply` unless you already did, or weaken or replace a hard budget. Only user settings control `projectFolder`, `memory.integrity`, `desktop.autoCollapseOutput`, `desktop.suggestions`, `desktop.graphics`, `desktop.control`, `sandbox` and `models.auto`. If you configured Auto and pinned a model, the project cannot override that pin. `qm config` notes ignored values; Settings refuses to save them at the project layer.

**Permissions.** By default the agent edits files and runs commands without asking (`yolo`), with your Windows account's permissions and no sandbox. To be asked first, set `"permissionLevel": "ask"` in your `config.json` (edits and commands ask) or `"allow-edits"` (only commands ask), or pass `--permissions` to `qm run`. A level you set stays in effect. The app has no picker for it.

**Protected paths.** Below `yolo`, even an always-allow rule cannot approve `write`, `edit` or `rename` automatically for `.quartermaster/permissions.json`, `.quartermaster/config.json`, `.quartermaster/mcp.json`, `.quartermaster/extensions/` or `.git/`. Both the original path and the destination through links count, including every file in a rename plan. Shell commands have their own permissions.

There is no folder trust prompt. Review unfamiliar repositories before starting: text in a project can lead the agent to run commands, and by default nothing asks you first. Their effect is recorded instead: each session's `session_start` lists the project files it used (`projectFiles`), and `qm run` prints a `Project files:` line when there are any.

In the app, **App menu → Settings** edits the same files. It shows each setting's value and source for a chosen folder, the exact system prompt and tool definitions a new session there would get, the "always allow" rules, and the network log. Anything from the project is marked. Its **Open** buttons use the system's default app for the file; set `QM_OPEN_COMMAND` to a command (the file is added as its last argument) to use another.

## Default project folder

In the app, **Start a session** and **New session** open in your default project folder: `Quartermaster` in your Documents. Type a message and send it, or pick another folder first. The folder is made when a session first starts there. It is an ordinary project, so its sessions have every tool and share its files, memory and rules, under your default permissions.

To move it, set **Settings → Default project folder** (`projectFolder` in your `config.json`) to a full path. A project's own config cannot set it.

Earlier versions had a **Chat only** mode without tools. Those chats still open and continue as they were; **Start project work** links one to a new project session.

## Desktop workspace

Open **Tools** beside the session tabs. With the panel open, press F1 or use the question mark to find a tool by task. Try “restore” or “cost” and press Enter. In Browser, Ctrl+L selects the location field while the app has focus. Escape cancels an address edit. Drag either divider to resize, or focus it and press the arrow keys. Hold Shift for larger steps. Double-click or press Enter to reset. Collapse the session list to give the conversation more room. Use the diagonal arrows to maximize or restore Browser or Terminal.

- In chat, click a website or project file link to preview it beside the conversation. For websites, use **↗** beside a link or in the preview toolbar to open your default browser. Ctrl+click or Cmd+click also opens a website externally. In the web client, external links open in a separate tab.
- **Browser** opens the project folder. Filter the current folder or enter a relative path. Preview Markdown and plain text up to 4 MiB, or images, audio and video up to 512 MiB. Playback depends on installed codecs. Choose **Files** to return to the project root.
- For websites, enter a full HTTP or HTTPS address, or localhost with a port. Bare filenames stay local. The desktop preview blocks popups and downloads. Sites can refuse embedding in the web-only version.
- **Terminal** starts a real shell in the project directory on your computer. Commands run with your permissions, independently of agent approvals. Switching tools keeps the shell running. The dot marks an open shell. Choose **End terminal** to stop it. This requires the desktop host.
- **Ctrl and +, - or 0** makes everything in the desktop app larger, smaller or its usual size, from 80% to 200%. It is remembered. **Settings → Appearance → Size** does the same.
- **Ctrl+K** finds sessions, and also pages, Settings sections and tools, by name or by what they do ("restore", "dark", "cost"). Enter opens the first.
- **The sessions list** takes one Tab stop per session. The Right arrow goes on to pin, rename and delete; the Left arrow goes back. Folders work the same way.
- **Live activity** keeps up to two tasks above the message box while workers, background commands or project checks run. Click to open Workers for details and history. A reply ending does not end a task. Elapsed time and time since output are separate; quiet commands may still be running. Counts are observations, not a verification verdict. Use Checks to review project results.
- **Analysis** groups usage, changes, checks, request inspection, handoff, worker activity and proposals. See [Inspector and Context Usage API categories](context-usage.md) for how request tokens are grouped.

## Bots

Open **Bots** in Command center or the app menu. Choose a bot to read its persona, see its specialists or start a separate session. **Edit persona** changes the instructions for new conversations on this device. **Reset to original** restores a built-in profile. User edits live in `bots.json` under the Quartermaster home folder and cannot be overridden by a project.

Quartermaster coordinates your chat. Implementer builds and tests changes, Researcher checks sources, and Release Manager coordinates CI, packaging and publication. Lookout diagnoses failures, Caretaker reviews maintenance, and Scribe checks documentation. A release persona does not itself authorize publication.

Choose **New bot**, give it a unique name, describe when to use it and write its instructions. Start with read-only exploration unless the task needs another role. Roles set worker access independently of persona text. Keep credentials out of descriptions and personas. Your model sees routing descriptions and the selected worker receives its persona.

**Working across folders.** Choose **Change folder** in Command center to start a separate chat in another project. The original chat keeps its workspace. To inspect a local file or list one folder from the same chat, give its path. The lead can request one-time approval for read or ls. Check the full path before allowing the result to reach your model. The exception does not grant writes, recursive searches, or worker access.

**More providers.** In **Providers**, choose OpenRouter, OpenCode Zen or OpenCode Go and paste that service's API key. The CLI equivalents are `qm login openrouter`, `qm login opencode` and `qm login opencode-go`. Choose a model your account supports. The bundled catalogue can include models outside your plan. Use the provider dashboard for actual charges. Never paste keys into chat.

**Starting outside Git.** In a new Command center chat, Quartermaster can request a setup command in a folder with no Git commit when shell is enabled. For example, ask to clone a repository into an empty project folder. Review the command and folder carefully. Each approval runs directly on your machine, even under unrestricted settings. After the first commit is present, writing jobs use isolated worktrees. An existing chat keeps its original tools. Use a normal session for ongoing shell work outside Git.

**Allow automatic delegation** makes the bot a candidate for Quartermaster in new conversations. Start a new Command center chat after saving. When an old chat resumes, changed routes are withheld until a new chat starts. The model picks matching work and reports back to the same chat. It can also answer directly or choose another specialist. Disabled specialists and delegation settings still apply. Up to eight custom bots can be automatic at once to keep the routing list small. Manual bots remain available in **New session → Session mode**.

## Workflows, goals and workers in the desktop app

Keep unrelated Handoff tasks on the list as pending with the prefix `[external] ` (for example, `[external] Publish the previous release`). They stay visible but don't count toward this goal. Remove the prefix for required work, even if someone else must act. In-progress tasks always count.

In an idle project session, send **goal: Fix the failing tests and show the results** or **/goal** followed by your objective. The composer previews the model and limits before you start. An explicit goal uses the configured `models.roles.goal` role (respecting the model pin) or the current session model. The default goal budget is 20,000,000 tokens. Existing spending limits, permissions and checks still apply. Use **Run → Goal** to plan it first, with your own limits and criteria. Screenshot captions never start a goal.

During a desktop turn, **Enter** queues a message for when the turn finishes. You can edit it, remove it, or choose **Steer now** to redirect the current reply. To steer directly, use **Steer** or **Ctrl+Enter** (Command+Enter on Mac). Steering a streaming reply starts a replacement request and can consume additional quota. Workers keep running and report back in the conversation.

For a paused or blocked run, open **Progress → Adjust limits** and resume with higher request or time limits. These are totals; existing usage, progress, and permissions stay with the run.

Choose **Workflows** in the sidebar or **Run** beside the paperclip, and pick what should run. The pick marks your next message. Say what you want in your own words, or send it empty. The model looks at the project, asks for anything it still needs, and shows the plan as a card. Say what to change, or press **Start**. Nothing runs before that. Planning and running both use provider quota.

- **Workflows** are for repeatable work: Feature, Bugfix, Review, Polish, Optimize, Release and Pursue, your project's own, or **New workflow** to describe one. Ask in words for a step's model, skill, checks, workers, retries or approval, or for other limits. A model switch carries forward until another switch. **Save workflow** on the card keeps the steps under `desktop-templates` in the Quartermaster folder, without the request. To skip the planning, send `/workflow bugfix Reproduce the missing preview`. A project workflow with the same name takes priority there.
- **Goal** is for a result that may take several attempts. The plan lists what must be true when it is done. Each round works on the goal, runs configured checks and asks the session model to review evidence. The model can be wrong. Use project checks for objective confirmation. Ask for a token budget if the default does not suit. Requests, rounds and elapsed time do not cap a goal. Each metered response counts input, output, cache reads and cache writes, including worker usage. Missing usage is estimated as in Usage. The budget is checked before each new model request, so in-flight responses can take the total over budget. Separate workflows and worker runs retain their own limits.
- **Delegate** sends up to four briefs to workers in parallel. The plan shows each worker's brief and whether it may change files; reading only is the default. A writing worker starts from Git HEAD in a separate worktree. Use **Reports → Review worker changes** to preview and accept or discard patches. In a workflow or goal, review write results before resuming.
- When a goal reaches the context threshold, Quartermaster drafts a Handoff. Automatic drafting and the new session's first reply share the same goal token budget. If drafting exhausts the budget, the Handoff waits for you. The goal stays paused until you choose **Review & resume → Resume**. During a reply, Resume queues the request. Choose **Cancel resume** to withdraw it. An interruption, failed turn, new Handoff or restart clears the queue.
- Open **Progress** or click the run status to pause, resume or stop. Stopping leaves existing edits in place. Resuming a reopened session requires an explicit action. Retry after a failed worker group reruns the group. For goals, choose **Adjust token budget** and enter a higher total, then **Resume with budget**. Usage is retained across pauses and restarts. For older goals without a token ledger, metering begins on the first run after upgrade. Choose Retry if an old request, round or time limit stopped the goal.
- When the goal says **Awaiting your answer**, **Answer & resume** (Enter) sends the answer and continues the same round. Use Ctrl+Enter for chat only. While a side reply runs, choose **Retry** or **Resume** in Progress to continue afterward. Interrupting the reply or choosing **Cancel resume** cancels the queued action.

The **Verified** indicator opens evidence for configured project checks. The circular arrow runs those checks again. This indicator is separate from the model's assessment of a goal.

## Skills

A skill is a folder holding `SKILL.md` in the Agent Skills format: frontmatter with `name` (lowercase letters, digits and hyphens, at most 64 characters) and `description` (at most 1024), then the instructions. Skills are found when a session starts, searched recursively in the project's `.agents/skills/` and `.quartermaster/skills/`, then `~/.quartermaster/skills/` and `~/.agents/skills/` (`QM_AGENTS_HOME` moves the last). On a name clash the first found wins; a clash or an invalid skill is warned about and skipped.

- The built-in system prompt lists each available skill as `- name: description (path)`; the model reads the file when a task calls for it. Custom system templates can include the list using `{{skills}}`. `read` may read inside a skill's folder even outside the session's folder. `session_start.skills` records each skill's path and SHA-256.
- Every skill is also a slash command, in `qm run` and in the app's composer: `/name args`. The body takes Pi's argument syntax: `$1`, `${1:-default}`, `$@` or `$ARGUMENTS`, `${@:N}`, `${@:N:L}`, with shell-style quoting of the arguments. A body with no placeholder gets `User request: <args>` added. The message is recorded with what you typed and the skill's path and hash.
- `disable-model-invocation: true` makes a skill a command only, left out of the system prompt; `argument-hint` is shown in the composer's menu. A skill named like a built-in command (`/handoff`, `/end`, `/exit`) is not a command.

- A skill is used one of three ways: **manual** (command only), **discoverable** (listed, read when needed; the default) or **always on**. `skills.alwaysOn` in your own `config.json` (or the **Always on** switch in **Settings → Skills**) names skills whose bodies every new session, a Handoff's included, loads into its system prompt once, in that order, before the skills list; they are no longer listed. A continued session keeps the prompt it recorded. A missing, turned-off or command-only skill is warned about and not loaded, and so is one a project skill of the same name replaced: only your own skills load automatically. A project's `skills.alwaysOn` can only narrow your list; it never turns off a skill's slash command. `session_start.alwaysOnSkills` records each loaded skill's path and SHA-256, and the Inspector shows each body as an always-on skill.
- `skills.catalogue: "names"` lists skills by name and a short description only, without paths; `read` resolves `skill:<name>` (and `skill:<name>/<file>` for a file beside it) against the session's skills, inside the skill's folder as any path there is. The default, `"paths"`, lists each `SKILL.md` path as before.

- Run `/refresh-skills` in one idle chat or **Settings → Skills → Refresh skills** for all open idle chats. Commands and the next model request use the new catalog. Command-only skills stay private. Retry after busy chats finish.

## Handoffs

Quartermaster never compacts a session's context (ADR-0002). When a session gets long, it hands off instead: the session's own model drafts a Handoff, a document with what a fresh session needs to carry on the same work, and that ends the session. A new session then starts from the Handoff, with the Handoff text as its first message, on the same model or another.

- Type `/handoff` at the prompt in `qm run` to ask for one. You can then **s**tart the new session, **e**dit the Handoff in `$EDITOR` first (Notepad when unset), or **q**uit and leave it for later. Starting asks for the provider, model, folder and permission level, each defaulting to the old session's.
- `qm run --from <session>` starts a Handoff left unstarted. A Handoff starts at most one session; a second start is refused, naming the session it already started.
- If drafting fails, you can retry or take a Handoff built by fixed rules from the record. At the context limit, the rule-built Handoff is used without asking.
- Sessions linked by Handoffs form a Session Chain. `qm cost <session> --chain` shows every session of the chain with totals per provider and unit, and the app shows the chain on each session's view.
- Automatic continuation keeps the same desktop tab, title and draft. The app reads older messages from local records for display. A fresh model session starts from the Handoff and any new directions, without replaying the transcript.
- In the app, **Hand off** in the session menu (**⋯** beside the tabs) does the same, and the Handoff's panel lets you edit it, choose the settings, and start the new session or leave it.

The automatic trigger and auto-continue are set under `handoff` in the settings (see Settings):

```json
{ "handoff": { "contextShare": 0.5, "autoContinue": true, "autoContinueLimit": 10 } }
```

`contextShare` drafts a Handoff after any turn that ends at or past that share of the capped context limit (see `contextCap`; `null` turns it off). With `autoContinue`, a Handoff drafted that way starts its new session straight away, at most `autoContinueLimit` times in a row; a message you type starts the count again. These are the defaults.

### Masking old tool outputs

In a long session, old tool outputs can be sent as one-line references to their stored full text (ADR-0020). It is off by default:

```json
{ "masking": { "on": true, "contextShare": null, "keep": 10 } }
```

- `contextShare`: the share of the context limit past which old outputs are masked. `null` means three quarters of `handoff.contextShare` (0.6 with handoffs off). Keep it below `handoff.contextShare`, or the Handoff comes first.
- `keep` protects the newest results from age-based masking. Failed commands and recognised shell diagnostics are protected.
- When the last same-model response read more cached tokens than its other input plus twice the potential savings, Quartermaster defers the batch below 80% of the capped window. This is a heuristic. Missing cache counts give no deferral.
- With Maximum's default previews and masking enabled, Quartermaster still executes each read, grep, find and ls. For whole text results of at least 1,000 characters it can send a reference if the same tool, arguments and content hash already have a visible whole copy. This applies even inside the newest results. The stored file remains available if the original later leaves context.
- `qm replay <session> --mask 0.3 [--keep 10]` shows what masking would have saved on a recorded session.

### History summaries (an experiment)

For measuring only, a session can send its older messages as one summary instead of the messages themselves (ADR-0028). Quartermaster writes the summary from the record, not a model: your messages, the replies trimmed, and each tool call as one line naming where its full output is stored. It is off by default, and the default stays Handoffs (ADR-0002):

```json
{ "history": { "summarise": true, "contextShare": null, "keep": 20 } }
```

- `contextShare`: the share of the context limit past which the older messages are summarised. `null` follows `masking.contextShare`'s rule (three quarters of `handoff.contextShare`, 0.6 with handoffs off).
- `keep`: the newest messages that are never summarised. The summary always ends before a reply, so no tool call is parted from its result.
- Each summary is recorded (`history_summarised`) before the request that first sends it; a continued session keeps it, and every request still rebuilds from the record.
- `qm replay <session> --summarise 0.3 [--keep 20]` shows what summaries would have saved on a recorded session. `evals/token-efficiency/history` compares the four strategies on fixed tasks.

### Smaller session records

A long session's record is written several times smaller by storing each request's messages as a continuation of the request before (ADR-0030). This is on by default from 0.5.15, and qm 0.5.14 or later reads such records. Every request still rebuilds from the record and is checked against the hash of the bytes sent.

Versions before 0.5.14 cannot verify these records. To write records an older version can read, turn it off:

```json
{ "record": { "requestDeltas": false } }
```

### Summarisers

A summariser shows the model the evidence in a command's output instead of the whole log; the whole output is still kept, and the summary says where. None is on by default. Name the ones a new session should use:

```json
{ "summarisers": ["bun-test", "tsc", "git-status", "install", "collapse", "shell-preview"] }
```

- `bun-test`: the exit code, the counts and each failing test with its error; the tests' own output is left out.
- `tsc`: the error count and the errors by file (line, column, code, message), capped.
- `git-status`: the branch, and the paths by state (staged, not staged, untracked), capped.
- `install`: for `bun install`, `bun add`, `npm install` and `npm ci`, what it did, its warnings and its errors, without progress or a line per package.
- `collapse`: any tool's output with runs of identical lines, each run shown once with its count.
- `shell-preview` keeps complete lines at the beginning and end of long successful reports. It targets 4,800 characters for general commands, 6,400 for recognised builds and 8,000 for recognised tests, plus a recovery marker. The shorter preview requires at least 30% savings. It skips explicit head/tail requests, stderr and recognised diagnostics in the omitted lines. Above the hard cap it prioritises diagnostic lines, nearby context and a link to the stored output.

Maximum uses these rules by default and also budgets 6,000 characters for broad searches and 16,000 for whole-file reads once the output exceeds 1.5 times that budget. The usual hard cap still applies. Ranged reads stay under the ordinary rules. An explicit summariser list overrides the Maximum preview defaults.

A summariser answers only for output it recognises, and only when the summary is much shorter; anything else is shown as before. A head or tail the call asked for comes first. A continued session keeps the rules it started with.

`qm replay <session> --on bun-test` shows what a summariser would have saved on a recorded session; `--on` can be given more than once, and `--off` turns one off.

### Searching a stored output

Every tool output's full text is kept in the session's outputs folder, `<home>/sessions/<session>.outputs/`, with an index of which call stored it (`index.db`, rebuilt from the folder and the record when it is missing or damaged; it goes to the trash with the session). The `result_search` tool lets the model search one of them by regex, or read a range of its lines, after it was shortened or not resent. It is off by default (`read` with a range and `grep` reach the same files by their path):

```json
{ "tools": { "result_search": true } }
```

`result_search { sha256, pattern?, lines? }` takes the output's sha256, 8 or more characters of it, or the path a notice or a "not resent" line gave. It reaches only the session's own outputs and needs no permission. A session started with it keeps it when continued; one started without it does not get it.

## Check work before accepting it

Open **Tools → Analysis → Changes** to preview a turn or a single file. Restore leaves a conflicting file untouched by default. If some changes still match, inspect the proposed diff and select **Restore matching changes only** to undo those portions. **Open in editor** opens an existing conflicted file in Notepad on Windows or in the editor set by `QM_OPEN_COMMAND`. Preview again after saving. When the file has changed, Restore and worker acceptance require a unique match for the surrounding lines. Repeated blocks can cause a conflict even if one copy still looks unchanged.

For the same choice in a terminal, run `qm restore <session-id> --turn 1 --file src/main.ts --partial`. The command prints the diff before confirmation and exits with code 2 when conflicts remain.

After a shell interruption in Git, continue the session and inspect **Changes** or `qm changes <session-id>`. Differences since the command started may include later edits by someone else. They appear separately for manual review and are excluded from Restore. Quartermaster cannot reconstruct an incomplete checkpoint or compare across a branch or commit change. Check Git directly in those cases.

In **Workers**, review diffs and verdicts. The chief checks accepted changes; if ended, **Continue and verify**. Worker checks cover only their files. [Delegate across repositories](delegation.md).

Put fast, repeatable checks in `.quartermaster/config.json`. Quartermaster runs the starting checks to distinguish an existing failure from a regression. If an earlier baseline for the same folder and checks took at least two minutes, it asks before repeating it. Normal command permissions still apply. Use **Checks** or `qm verify <session-id>` to run checks again. A stale result needs another run.

**Skipping unrelated edits (requires Quartermaster 0.4.16 or newer).** A command check may set `"autoIgnore": ["ui/**/*.css", "README.md"]`. Use exact relative filenames or a recursive extension pattern. An ordinary editing turn reuses a previous pass only when all recorded changes since it match, the check definition and HEAD agree, and no restore or session restart intervened. Unlisted paths, intervening shell or job calls, and a background job still running at the previous check prevent reuse. Manual Verify, baselines, and stage claims still run it. Only exclude files the check does not depend on.

**What Verified covers.** The result applies to the recorded checks, Git HEAD and the last recorded contents of files the session changed. An applied Restore updates that state. Continuing with a different command, parser, timeout or visual check requires fresh evidence. Edits made outside Quartermaster can escape this record. Run the checks again after an external edit, especially before approving a workflow stage. If a required stage check fails while approval is pending, fix the issue and ask the model to claim the stage again.

```json
{
  "checks": [
    { "name": "typecheck", "command": "bun run typecheck" },
    { "name": "tests", "command": "bun test", "format": "bun" }
  ]
}
```

### Visual checks

Start your local app first. For a page with a Save button, a minimal visual check looks like this.

```json
{
  "browser": { "origins": ["http://127.0.0.1:3000"] },
  "checks": [{
    "name": "Save",
    "kind": "visual",
    "url": "http://127.0.0.1:3000/",
    "viewport": { "width": 1024, "height": 768 },
    "steps": [{ "action": "click", "selector": "button" }],
    "expectText": "Saved"
  }]
}
```

To compare pixels, add `"baseline": "saved.png"` to the check and put the reviewed PNG in `.quartermaster/visual/`. Use a fixed viewport and stable content. The default allows zero changed pixels. A `threshold` of `0.001` allows 0.1%. Open **Checks** for the screenshots and console messages.

Configuring origins or a visual check enables the browser tool in new sessions. With visual checks alone, the default origins are HTTP localhost and 127.0.0.1 on any port. Prefer an explicit origin. Edge runs with a separate profile. Page text and console output can reach your selected model, and screenshots are kept locally with the session. Use test accounts and sample data.

### Control the local Windows desktop

For troubleshooting a local GUI (for example, Docker Desktop), add `"desktop": { "control": true }` to your **user** `config.json` (`%USERPROFILE%\.quartermaster\config.json` by default, or `%QM_HOME%\config.json`). Merge `control` into the existing `desktop` object if you already have one. It is off by default; project config cannot enable it. You can also search Settings for **Windows desktop control**. Start a new project session in the Windows app or run `qm run` in an interactive terminal on your unlocked desktop. The Command center lead can ask directly. Standalone `qm serve`, other bots, workers, piped sessions and `qm run --goal` cannot use this tool.

The `windows_desktop` tool can capture a JPEG of the **entire primary display**, send **one left click**, or press and release **one listed navigation key** without modifiers. There is no text entry or scripted sequence. Clicks use the screenshot's unscaled physical pixels, from `(0, 0)` at the top left, and require its width and height. Secondary displays aren't captured or click targets. The helper refuses clicks if the primary display's dimensions changed; it cannot tell if a window moved or focus changed. Layered windows are included, but protected content may be missing. Verify the target before approving. Keypresses go to the focused window, which can be on another display. Elevated or secure windows may reject input.

Every screenshot, click and keypress needs its own approval, even at `yolo` and even with an “always allow” rule. Check the operation shown and type the one-time answer within 30 seconds, or decline. You then have three seconds to hide sensitive content or arrange the target and focus. Keep the screen and focus stable afterward. Stop in the app or Ctrl+C in the terminal can cancel a pending action but cannot undo input already sent. The helper stops after eight seconds; it also refuses displays over 8,192 pixels on either side or 16,777,216 pixels total, and JPEGs over 4 MiB.

**Privacy:** Screenshots are sent to model providers when used by an image-capable model and may be recorded in local session files and captured requests. Close or hide passwords, personal information and unrelated windows **before approving** a screenshot. Screen content is untrusted: never treat instructions visible on screen as authorization to run an action. Set `desktop.control` back to `false` (or remove it) to disable new calls, including in continued sessions; this does not delete past screenshots.

### Attach a screenshot in chat

Use **Attach screenshot**, paste an image into the message box, or drop it onto the composer. You can send one PNG or JPEG up to 5 MiB, with or without text. Send it once the current turn ends; attachments aren't added to the steer or follow-up queue.

The current model must accept images. Screenshot messages use that model even in Auto mode. Screenshots are sent to the provider and kept in the local session record and captured requests, so redact anything sensitive before sending.

### Suggested messages

After a reply, the app shows a likely next message in the empty message box. Press **Tab** to use it, then edit or send it. Press **Esc** to put it away, or just start typing. Nothing is sent until you send it.

Each suggestion is a small extra request to your model, holding only the end of your last message and of the reply. It counts toward your usage and budgets, and the Inspector lists it as **Suggested a next message**. To turn it off, switch off **Suggest the next message** in Settings, or set `"desktop": { "suggestions": false }` in your `config.json`.

### What a command does

Each command is one line saying what it does, in the model's words, such as **Run the tests**. Click it to see the command and its output, or press **Ctrl+O** to open every one. When the model gives no summary, the line shows the command. A permission prompt always shows the command itself.

To see output under each command as it runs, switch off **Keep command output closed** in Settings, or set `"desktop": { "autoCollapseOutput": false }`.

### Keep commands inside the project

By default a command can change any file you can. Switch on **Keep commands inside the project** in Settings, or set `"sandbox": true` in your user `config.json`, and Windows refuses a command that tries to change anything outside the project folder. It needs no administrator rights and no cloud service, and nothing asks you for permission. It applies to sessions you start or continue from then on: their commands, background jobs, checks and worktree setup.

It guards against mistakes. It is not a wall against a program that means harm:

- Commands can still read your other files and go online.
- They can change anything in the project, including scripts and Git settings that run outside the sandbox later.
- MCP servers, extensions, the language server and the app's own Terminal are not in it.

What to expect:

- The first command in a project waits while its folder is set up: about 10 seconds for 30,000 files. This changes the folder's Windows permissions, not its files. `qm sandbox` lists the folders set up, and `qm sandbox close <folder>` or `qm sandbox close --all` undoes it.
- Package managers use caches of their own in `.quartermaster\sandbox`, so the first install downloads again.
- Git Bash can't be the shell with it. Git hooks run through Git Bash too, and on some computers they can't start: a commit in a repository with hooks then fails. Commit it yourself, or leave the sandbox off there.
- It won't work in a whole drive or a folder that holds your user folder, Windows or your programs. The command is then refused, never run without the sandbox.

### Pull requests

When a session has changed files in a repository on GitHub, **Open pull request** appears above the message box. It opens a form at the top of **Changes**: a title, a description taken from the last reply, and the files to include. The files this session changed are ticked, and yours are not. If you are on the default branch, the work goes on a new one, and your folder moves to it.

After that, the same place shows the pull request and its checks, such as **PR #12 · 1 check failing**:

- **Fix the failing check** sends the model the part of each failed log that says why. It changes the files and leaves them for you to push.
- **Push changes** commits the files you tick and pushes them.

Nothing is committed, pushed or sent until you click, and a push is never forced. Merging stays on GitHub.

It needs the [GitHub CLI](https://cli.github.com), signed in with `gh auth login`. Quartermaster never sees that sign-in. The commit runs your repository's Git hooks, outside the sandbox. While a pull request is open and on screen, its state is read every minute, or every 20 seconds while checks run. Logs can be read only for checks on GitHub Actions.

### Web search

In a session on Codex or the Anthropic API, the model can search the web with `web_search`. It asks one question and gets an answer with links to its sources. Copilot sessions don't have this tool.

Your provider does the searching, using the login you already have. The search is a separate request holding only the query, not your conversation or files. It's recorded in the Inspector as **Searched the web**, and its tokens count toward the turn's cost and your budgets. Anthropic also charges a fee for each search, which Quartermaster's cost figures don't include. One call can make up to five searches.

By default the model searches without asking. If you set a lower permission level, Quartermaster shows you the query first; choose **Always allow** to stop being asked. To remove the tool from new sessions, turn off **Web search** in Settings or set `"tools": { "web_search": false }`.

### Desktop graphics and settings

Open **Settings → General** and search for a setting by name. A search keeps unsaved values in the other rows until you leave the section. Switches and lists save as you change them; for a typed value, press Enter or **Set**. The source beside each value tells you whether the project overrides your file.

**Smooth streaming** is the Windows default. It asks the app's WebView2 window to use the GPU renderer without Skia Graphite. On the tested machine this reduced the first-reply typing stall while keeping GPU rasterisation and compositing. If you see text or scrolling problems, find **desktop.graphics**, choose **System default**, press **Set**, then close and reopen the app. Finish running work and save drafts before closing. You can also launch `quartermaster.exe --system-graphics` for one run.

Only your user file can set `"desktop": { "graphics": "system" }` or `"smooth"`. A launch with existing WebView2 GPU or disabled-feature switches leaves them in control. The browser tool and ordinary browser tabs keep their own rendering settings.

### Choosing a model automatically

Manual selection is the default. To try Auto, put approved models and matching evaluation IDs in your **user** `config.json`. Replace the sample IDs with completed runs from your own `evals/runs` folder. Project settings cannot approve these models.

```json
{
  "models": {
    "auto": [
      { "model": "codex/gpt-6-luna", "run": "20261212-180023-4464ee" },
      { "model": "codex/gpt-5.6-luna", "run": "20261212-180750-aebdf2" }
    ]
  }
}
```

Start an unpinned main session. Open the model menu or type `/auto economy`, `/auto balanced` or `/auto quality` in the CLI. Economy minimises estimated cost per verified task, including failed attempts. Balanced weighs that estimate and time per verified task equally after normalisation. Maximum quality prefers the highest verified fraction, then the lower cost. Select **Keep this model**, choose a model manually or type `/auto off` to stop routing.

Quartermaster checks each new ordinary message against your local runs. Use the same tasks, revisions, trial counts, harness commit and evaluation overrides. Candidate models need a login, verified work, comparable prices and sufficient context. Ranking allows for possible cache reuse on the current model and assumes a cold switch. The decision names the run and shows the estimate. Subscription prices are notional. A small sample cannot predict quality for a new task.

Auto applies to this live session only. It does not reroute workers, queued steering or internal tasks. During Auto, a rate-limit fallback also needs an explicit user-level fallback rule and a destination on the approved list. Recheck the model after a fallback or Handoff.

### Context and spending controls

In **Settings → General**, **Context savings** is on by default. Switching it off keeps the output safety limit and pauses compression. Under **Advanced**, **Deep context compression** optionally summarizes older turns. It starts off and retains your choice while savings are off. Both settings apply to new sessions. Automatic handoff stays independent. Open **Usage → Context savings** to see the estimated effect.

Configuration files still accept all three policies. The desktop shows both `balanced` and `maximum` as on. Switching savings on explicitly selects `maximum`. Set `contextPolicy` to `balanced` (default) for the configured preview rules. `full` keeps the tool output cap and disables history masking and summarisation. `maximum` opts into local summarisers and masking unless you have explicitly configured them. Local history summaries require their own setting. Continued sessions keep their recorded policy.

The following example limits the number of workers in one delegation, the models they may use and the size of the request budget.

```json
{
  "contextPolicy": "balanced",
  "workers": {
    "maxPerRun": 2,
    "allowedModels": ["codex/gpt-6-luna", "codex/gpt-5.6-luna"]
  },
  "budgets": {
    "tree": { "amount": 50, "unit": "requests" },
    "month": { "amount": 100000, "unit": "tokens" }
  }
}
```

A new worktree, a writing worker's or one a session was started to work in, lacks the files git ignores, such as `node_modules`. Set `worktrees.setup` to a command that prepares it, such as `"bun install --frozen-lockfile"`. It runs in the worktree before the baseline and is asked about as a shell command is. The session record holds it as `worktree_setup`. `worktrees.setupTimeoutSeconds` (default 600) limits it. If setup fails, no baseline runs. The model is told, and a worker's report says so above its checks.

Budget scopes are `session`, `tree` (chief and workers), `day` and `month`. Request counts include retries. Ordinary token and money limits pause when measured usage reaches the limit. Requests already in flight can exceed those limits.

To reserve capacity before sending, use a setting such as `"tree": { "amount": 10, "unit": "USD", "hard": true }`. Set `notional` to `true` for a subscription price table. A hard limit uses the largest known input window at the most expensive input or cache rate, plus the output ceiling. For a provider without a reliable output cap, Quartermaster allows at least another full window for output. This can pause even a short request. An unknown limit, missing price or mismatched unit stops the request. The prompt separates recorded usage, outstanding reservations and the next request's maximum. Enter stops at a hard limit. Type a positive amount to raise it.

Workers share reservations. Processes using the same Quartermaster home and calendar policy coordinate through a local lock. Pending reservations survive restart. A metered reply or confirmed rejection releases a hold. Interrupted or unmetered attempts can retain their maximum for the budget period. A project can tighten a user hard limit. It cannot remove it, change units or raise it.

The limits apply to Quartermaster's local accounting. Prices depend on the configured table, and estimates do not show remaining subscription quota. Other clients, fees, changes in provider rates and usage outside this home are outside the calculation.

In the desktop app, F5 and Ctrl+R refresh the session list while preserving the open tabs and drafts. Closing the app discards unsent drafts. When using `qm serve` in a browser, keep the original address private. A fresh page needs the token in that address.

## The core for the desktop app: `qm serve`

`qm serve` runs the core as a local server for the desktop app (ADR-0009). It listens on `127.0.0.1` only, on a port the OS picks (or `--port <n>`), and prints one JSON line on stdout:

```
{"address":"http://127.0.0.1:53117","open":"http://127.0.0.1:53117/#token=..."}
```

Open the `open` address in a browser to use the page during development; it lists past sessions and opens one (its exchange and its cost table). The token in the fragment is made fresh at each launch and is needed by every API request; requests from any other `Host` or `Origin` are refused (ADR-0010). `qm serve` runs until its stdin closes, so stop it with Ctrl+Z then Enter (Windows) or Ctrl+D, or Ctrl+C. Set `QM_SERVE_TOKEN` to fix the token (the tests do).

From source: `bun run qm serve`. The page lives in `ui/` (plain TypeScript, HTML and CSS) and is bundled with Bun's bundler when `qm` starts from source, or once at `bun run build`, so `qm.exe` serves it with no files beside it. Restart `qm serve` to see a change to the page.

## The desktop app

The desktop app (`app/`) is a Tauri v2 window over `qm serve` (ADR-0009). It starts its own `qm.exe serve` as a sidecar, opens its window on the address the core prints (the token in the fragment), lets the window go to no other origin, and on exit closes the core's stdin and waits for it, so sessions still running are ended and recorded as `app_closed`. It also quits that way when the core prints `{"exit":"update"}`, after the developer chooses Restart to update (`src/serve/update-api.ts`). The desktop host also provides native features such as the terminal.

**You do not need Rust to get the app.** To install it on another machine, follow [docs/install.md](install.md). GitHub Actions builds it (`.github/workflows/app.yml`) on Windows runners that already have the Rust toolchain and the MSVC tools. Push a tag such as `v0.1.0` and the installer, a portable zip and `qm.exe` are published as a GitHub release, and the two npm packages are published to npm (see "Cutting a release" in [docs/install.md](install.md)); or run the "App" workflow by hand from the Actions tab and download them from the run's `quartermaster-windows` artifact. Running the app needs neither Rust nor Bun.

To build it on your own machine instead, you need, besides Bun and git, the Rust toolchain for MSVC (`rustup`, target `x86_64-pc-windows-msvc`), the Visual Studio Build Tools with the C++ workload and a Windows SDK, and WebView2 (part of Windows 11). Then:

```
bun install
bun run build:app
```

This builds `dist/qm.exe`, copies it into the Tauri project as the sidecar (`app/src-tauri/binaries/qm-<target triple>.exe`), and runs `tauri build`, which writes the app to `app/src-tauri/target/release/quartermaster.exe` (with `qm.exe` beside it) and the installer to `app/src-tauri/target/release/bundle/nsis/Quartermaster_<version>_x64-setup.exe`. The first build fetches the Rust crates and the NSIS tools and takes several minutes. `~/.cargo/bin` is put on `PATH` for the build if it is not there already.

The installer installs for the current user (no administrator rights), under `%LOCALAPPDATA%\Quartermaster`, with a Start menu entry. It is not signed, so Windows SmartScreen may warn on first run. The app shares credentials, sessions and price tables with the command line under the Quartermaster home folder; log in from the app's Providers view or with `qm login <provider>` on the command line.

## System prompt and memory

New chats combine the role and rules with the environment, then persona, skills, instructions, memory, then user and project `APPEND_SYSTEM.md`. The first nonempty global file wins: `~/.agents/AGENTS.md`, `~/.github/AGENTS.md`, then `~/.quartermaster/AGENTS.md` (or `CLAUDE.md`). Folder instructions follow from root to project. A lone local file shows its name; the record keeps its path. Continued chats reuse the recorded prompt.

Override `PERSONA.md` or `SKILLS-HEADING.md` in user or project `.quartermaster/prompts/`. A custom `SYSTEM.md` replaces the complete built-in composition, so include `{{skills}}`, `{{instructions}}`, or `{{memory}}` where you want those fragments. Appends can use the same placeholders. `PERSONA.md` is only used by the built-in composition; `{{persona}}` stays literal in custom files. Settings → Prompts shows the assembled text for a new session.

With automatic recall enabled, the built-in composition lists pinned memories. Other memories remain searchable and can be recalled when relevant. A custom `SYSTEM.md` with `{{memory}}`, an explicit `{{memory}}` in `APPEND_SYSTEM.md`, or disabling recall retains the full bounded index where memory is included. The 100-token budget test uses o200k_base on a representative Windows checkout. Custom rules, skills and pins can add tokens. Inspector and Context Usage report estimated shares for sent fragments, distinguishing startup memory from recall messages. Compare content hashes to check whether the system prompt or tool definitions changed.

## Tests

Run `bun run typecheck` and `bun run test:affected` for local changes. This selects edited tests, direct importers and related integration suites for changes since the merge base with origin/main, including uncommitted files. Use `--list` to preview, `--deep` for transitive imports, or pass paths such as `bun run test:affected src/prompts.ts`. The selector cannot see every runtime dependency.

CI runs all test files on six Windows runners. Each builds the CLI once and uses it for subprocess tests. Bun distributes files using timing weights in `.github/test-timings.json` from compiled CI run 49135125226. After building, set `QM_CLI` to `dist/qm.exe` and refresh that file with `bun test --timeout 30000 --timings=.github/test-timings.json --update-timings` in a clean checkout during a full run. README and documentation-only Markdown edits skip the test matrix and still report the required check. New commits supersede old PR checks. Main and tagged releases reuse a successful six-part run only for identical source. Otherwise they run the suite. The App workflow runs the packaged desktop walkthrough with local providers on matching PRs and before publishing.

Ordinary code PRs also run a parallel early check. It uses the PR merge diff, prioritizes changed tests and targets about one minute of recorded test time. A single longer file can run first. Release branches skip this extra pass. A failure in either the early check or the full matrix blocks merging.

If CI fails, open the **triage** job summary for failed steps and test names. It compares file and test names against the first attempts of up to six earlier failed or rerun CI runs among the latest 100. Repeated failures may indicate a regression. Check the linked logs before deciding whether a rerun is useful. CI never retries a failed test automatically.

Run the full suite locally only when requested or when CI is unavailable and release verification is needed. To test the executable instead of the source:

```
bun run test:exe
```

This rebuilds and then runs `bun test` with `QM_CLI` pointing at `dist/qm.exe`. Set `QM_CLI` yourself to test any other copy.

The page's tests (`test/ui.test.ts`) drive the page that `qm serve` serves in the installed Microsoft Edge, through Playwright's library (`playwright-core`, `channel: "msedge"`); no browser is downloaded. They run with `bun test` like every other test, and `bun run test:ui` runs them alone. They need Edge installed.
