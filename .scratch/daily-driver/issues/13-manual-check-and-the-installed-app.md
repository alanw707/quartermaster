# 13: Manual check against real providers, and the installed app

**What to build:** Nothing new, unless the check finds defects, which are fixed here or in follow-up tickets. Run milestone four end to end against real Copilot and Codex in the **installed** app. Click it through by attaching Playwright to the window's WebView2 (`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=…`, as in milestone three's ticket 10).

**Blocked by:** 01–12

**Status:** done

**Covers stories:** 24, 47

- [x] Log in to Copilot and Codex from the Providers screen, then log out and back in. The network log shows the calls with secrets masked.
- [x] A real project with `AGENTS.md` and a project `.quartermaster/` (one config value, one prompt override, one rule):
  - the session's first request shows them, with their sources in the Inspector;
  - the header shows that project files applied. *(It did not. Fixed here: see Defects.)*
- [x] The model explores with `grep`/`find`/`ls` without a single prompt. An "always allow" rule made mid-session stops the next prompt. A yolo session runs unasked and says so. *(The app could not start a yolo session. Fixed here.)*
- [x] Two sessions in two tabs, live status in the sidebar, and markdown, cards and diffs throughout.
- [x] A session ended, the app closed and reopened, then the session continued. The continued request reads from the provider's cache, and every request of the session verifies. *(Every request verifies, and the continued request repeats the last request's prefix byte for byte. Copilot read 0 cached tokens on the first continued request and 1,024 on the next. See the figures.)*
- [x] A Settings change and a prompt override checked in the Prompts tab, then a new session using them.
- [x] Findings, and any defects with their fixes, recorded in this ticket's Comments.

## Comments

**2026-12-10, done except the logout and login.** Run against the installed app: `%LOCALAPPDATA%\Quartermaster\quartermaster.exe`, built from `milestone-4-daily-driver` at `d5b10b9`, then rebuilt and reinstalled at `8128ca1` with the fixes below. It was started with `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333`, and Playwright (`chromium.connectOverCDP`) drove the window's own page, served by the sidecar `qm.exe serve` on `127.0.0.1:<port>`. Driver scripts and screenshots are in the session's scratch folder (`m4-13\`), outside the repository.

The project was a throwaway git repository (`proj`, branch `main`):
- `AGENTS.md` (two lines: keep answers short, use few tools);
- `.gitignore` ignoring `secret.log`;
- `src/greet.ts`, `src/math.ts` (with a `TODO`);
- `.quartermaster/config.json` `{ "provider": "copilot" }`, plus `"model": "gpt-4.1"` added through Settings (below);
- `.quartermaster/APPEND_SYSTEM.md`, and `.quartermaster/prompts/tools/ls.md` copied through the Prompts tab and edited;
- `.quartermaster/permissions.json` with the rule `{ shell, "git status" }`.

A second folder, `proj2`, held only an `AGENTS.md`.

Models: Copilot `gpt-4.1` for everything, and one short Codex session on `gpt-6-luna`.

### Per item

- **Providers.** The screen shows Anthropic "Not logged in", and GitHub Copilot and Codex "Logged in", each with "Log in again" and "Log out". Logging out and back in was not done: Copilot's login needs the developer to enter a device code on GitHub.
  - **Network log** (Settings → Network, and `~/.quartermaster/network.jsonl`): seven real calls, newest first, each with time, provider, feature, method, address, status, duration and size:
    - five Copilot `model listing` `GET https://api.individual.githubcopilot.com/models` (200, 47,605 bytes, 112–738 ms);
    - two Codex `model listing` `GET https://chatgpt.com/backend-api/codex/models?client_version=0.200.0` (200, 844,398 bytes).
  - No token exchange or renewal happened during the check: the stored Copilot token was still valid.
  - A scan of the log for `token=`, `code=`, `key=`, `Bearer`, `gho_`, `ghu_` and `eyJ` found nothing.
  - **Left for the developer:** on the Providers screen, Log out of Copilot and Codex, then Log in (Copilot shows the device code and the address; Codex opens the browser). Then check that Settings → Network lists Copilot `login` and `token exchange` and Codex `login`, with no code or token in any address.
- **Project files and the first request.** Session `20261210-031222-d2f16b`, Copilot `gpt-4.1`, in `proj`.
  - `session_start.projectFiles` lists `.quartermaster/config.json`, `.quartermaster/permissions.json`, `.quartermaster/prompts/tools/ls.md` and `.quartermaster/APPEND_SYSTEM.md`.
  - `prompts["tools/ls.md"]`, `appendSystem` and `instructionFiles` carry the project paths.
  - The drawer's Inspector, on request 1:
    - verifies the request (`sha256:2db779fd…`, 4,786 bytes);
    - under the system prompt part, lists `SYSTEM.md: builtin`, the project's `APPEND_SYSTEM.md` and `instructions: …\proj\AGENTS.md`;
    - under the tool definitions part, lists six built-in tool files and the project's `tools/ls.md`.
  - **The header did not say that project files applied** (defect 1). After the fix, both the live view and the past view show "project files applied: …" with the orange `project` badge, and the permission level.
- **Search tools, no prompts.**
  - "Using only the ls, find and grep tools, find which file in src has a TODO" made one `grep` call (`/TODO/ in src/*`). A second message made one `ls .` and one `find *.ts` call.
  - None of them prompted. `ls` left out the ignored `secret.log`.
  - The cards show `/TODO/ in src/*`, `.` and `*.ts`, with the full output folded.
- **Always allow, mid-session.**
  - `Get-Date -Format yyyy` prompted.
  - In the sidebar, the session read "waiting for permission" and its tab "gpt-4.1 waiting for permission".
  - "Always allow…" opened the box with the core's proposal `Get-Date`. "Save rule and allow" ran the command and printed "(always allowed from now on: shell commands starting with "Get-Date", saved in …\proj\.quartermaster\permissions.json)". The file then held both rules.
  - The next message's `Get-Date -Format MM` ran with no prompt: "shell: allowed (by rule)".
  - After the app was reopened, the continued session's `Get-Date -Format dd` also ran by the rule.
- **Yolo.**
  - Before the fix, the new-session form offered only ask and allow-edits, so the app could not start a yolo session (defect 1).
  - After the fix, session `20261210-032808-f7b9c9` was started with yolo in `proj`. The project's provider and model were preselected from the recent folder, and yolo was chosen by hand.
  - Its header says "permission level yolo: every write, edit and command runs without asking." in the warning colour, with the project files below it.
  - The model wrote `notes.md` and ran `Get-Content notes.md` with no prompt. The record's `permission` events carry `how: "yolo"`, and both requests verify.
  - Small: the log line says "write: allowed (by level)", from `by`, not "yolo". The header and the record say yolo.
- **Two tabs, live status, rendering.**
  - With session 1 waiting on an edit prompt, a Codex `gpt-6-luna` session in `proj2` was started in a second tab. The tabs read "gpt-4.1 waiting for permission" and "gpt-6-luna idle".
  - The Codex session took a message and replied. It ignored the request for markdown and answered "I'll help with that."
  - Back on tab 1, the edit prompt showed a diff (`- // TODO: add subtract` / `+ export const subtract = …`). Allow applied it, and the card shows "+1 -1" and the diff.
  - The reply rendered as markdown: a `<ul>` bullet and a `ts` code block highlighted by highlight.js (`hljs-keyword`, `hljs-title function_`, …).
  - The `continued` separator showed after the break. Screenshots: `23-edit-diff-markdown.png`, `33-yolo-header.png`.
- **Continue after closing and reopening.**
  - Session 1 was ended with "End session" (`user_exit`). The Codex tab was left open, and the window was closed: that session ended `app_closed`. No `qm.exe` was left.
  - The app was then rebuilt and reinstalled with the fixes, and started again. Session 1's past view offered Continue. Continue reopened it in a tab with the same header, and a message ran in the same record (`session_end` at seq 73, `session_resumed` at seq 74).
  - `qm request 20261210-031222-d2f16b 1` through `12` (from `dist\qm.exe`): all 12 say "Verified: … rebuilt from the record, matches the hash of the bytes sent". Request 13 does not exist. The Codex session's only request and the yolo session's two verify too.
  - Request 11, the first after the break, repeats request 10's messages byte for byte and adds the new ones. Its tools and model are the same.
  - **Cached tokens** (Copilot `gpt-4.1`, prefix about 1.4k tokens):

    | requests | cached-read tokens |
    |---|---|
    | 1–5, 7, 8, 10 | 0 |
    | 6, 9, 12 | 1,024 |
    | 11 (first after the break) | 0 |

    So the provider's cache was read on the turn after the break (1,024 of 1,794 input), but not by its first request. Before the break, Copilot cached just as unevenly: turns 2 and 4 each drew a "no cache benefit … prefix was unchanged" notice. At this prompt size Copilot's caching is erratic, so this is not a sign that continuing breaks the prefix; the byte comparison shows it does not.
  - The Codex turn read 0 cached tokens, as a first request does.
- **Settings and Prompts.**
  - Settings → General, with `proj` loaded, showed `provider copilot (project)`. `model` was set to `gpt-4.1` in "the project's file", which wrote `.quartermaster/config.json` keeping `provider`.
  - Prompts → Prompt files → `tools/ls.md` → "To the project's" copied the built-in. A sentence was appended to the copy, and the preview then showed it with the project's path as its source.
  - Permissions listed the project rule `shell / git status (project)`. Network is above.
  - The preview (`GET /api/prompts/preview`, saved at the time) was compared with session 1's first request (`qm request … 1`):
    - the system prompt is equal byte for byte;
    - all seven tool definitions are equal in name, description (`ls` with the override) and parameters.
- **The folder picker.** The page has `__TAURI_INTERNALS__`, and "Choose folder…" opened the real Windows folder dialog, titled "Project folder", from the installed window: the capability's `http://127.0.0.1:*/*` matched the random port. The dialog cannot be driven from the page. It was driven through Win32 instead: the path set in its Folder box, then "Select Folder". The form then held the folder, with the project's `copilot` / `gpt-4.1` preselected.
- **Settings' Open on a `.md`.**
  - On this machine `.md` has no app set. Before the fix, Open answered 200, `explorer.exe <file>` ran and exited, and nothing at all appeared (defect 2).
  - After the fix, Open shows Windows' "How do you want to open this file?" picker (`OpenWith.exe`), which was then closed.
  - A file type with an app set opens in that app, as before; the path goes to ShellExecute unparsed.

### Defects and fixes

1. **The app could not start a yolo session, and no header showed the permission level or the project files** (stories 13 and 22; ticket 04's comments left the header to ticket 08, which did not do it). Fixed in `3e61085`:
   - `GET /api/sessions/:id` now carries `start: { permissionLevel, projectFiles }`, read from `session_start` (`startFacts` in `src/serve/sessions-api.ts`).
   - The live and past views show it under the facts line (`StartFacts` in `ui/components/common.tsx`): `#permission-level`, with yolo in the warning colour, and `#project-files` with the `project` badge.
   - The form's permission select offers yolo. It is never preselected from settings: `PERMISSION_LEVELS` stays the preselectable pair. It is also offered in the Handoff panel, which keeps a yolo session's level.
   - Test: the new Playwright test in `test/ui-layout.test.ts`:
     - yolo is offered but not preselected, chosen and started;
     - the header says yolo and lists the project files;
     - a shell call runs with no prompt, and the record has `permissionLevel: "yolo"` and `how: "yolo"`;
     - the past view says the same;
     - an "ask" session in a bare folder says "permission level ask" and lists no project files.
   - `bun run typecheck`, and `bun test --path-ignore-patterns='.claude/**'`: 466 pass.
2. **Settings' Open did nothing for a file type with no app set.** Fixed in `8128ca1`: on Windows the file is opened with `rundll32.exe shell32.dll,ShellExec_RunDLL <file>` (ShellExecute's "open"), which shows the "Open with" picker when no app is set. `openCommand(file, platform, custom)` is exported from `src/serve/settings-api.ts`, with a test in `test/serve-settings.test.ts` (the `QM_OPEN_COMMAND` test is unchanged). Checked in the reinstalled app as above.

### Other findings, not fixed

- **The view went back to a session twice.** Twice the middle pane showed a session view in place of the screen just left:
  - once a past session's view, after the first "Choose folder…" click opened the native dialog;
  - once the yolo session's tab, after Settings' Open.

  Neither came back in two retries of the same steps, so the cause is unknown. Watch for it in daily use.
- **Yolo calls in the log read "allowed (by level)".** The page's line comes from `by`; `how` (`yolo`) is in the record. "by yolo" would read better.
- **Folder groups.** The sidebar's groups for new folders (`proj`, `proj2`) showed collapsed.
- The continued session's system prompt keeps its recorded date (`2026-12-09`), as designed: the texts are fixed at start.

### Left for the developer

- Log out of and back in to Copilot and Codex from the Providers screen, and check the network log's login and token-exchange lines (see the Providers item).

No `qm.exe` (or `quartermaster.exe`, or an `OpenWith` the check started) was left running at the end; every app run was closed through its window.

**2026-12-09, coordinator.** The yolo wording is fixed: a decision made by the yolo level now reads "allowed (by yolo)" in the live log and the past-session view (`how === "yolo"`); the page tests pass. The view jumping back to a session (not reproduced) and new folders' sidebar groups starting collapsed are left for milestone six's friction list.

**2026-12-10, developer and coordinator.** The developer logged out of Copilot and Codex on the installed app's Providers screen and back in. The network log shows the Copilot `login` (POST `github.com/login/device/code`, then polls of `github.com/login/oauth/access_token`) and `token exchange` (GET `api.github.com/copilot_internal/v2/token`), and the Codex `login` (POST `auth.openai.com/oauth/token`), all 200. The entries hold only time, provider, feature, method, address, duration, status and bytes; a scan found no token, device code or authorization code in them. Ticket 13 is done.
