# 03: Search tools, the shell setting, tools on and off

**What to build:**

- **Search tools.** Three read-only tools, written in TypeScript with no external binaries:
  - `grep`: regex over file contents, with optional glob filter and context lines;
  - `find`: glob over paths;
  - `ls`: one folder, with sizes and types.

  They are confined to the session's folder, respect `.gitignore`, are capped by the tool output cap, and never ask permission.
- **Shell setting.** The shell tool takes its shell from settings: `powershell` (default) or `bash`, meaning Git Bash found through Git for Windows. Its description and the system prompt's `{{shell}}` follow the choice.
- **Tools on and off.** Settings can turn any built-in tool off.

**Blocked by:** 01

**Status:** done

**Covers stories:** 16–19

- [x] `grep` returns `path:line: text` lines, sorted by path. `find` returns paths. `ls` returns entries with `/` on folders. Each says when it was cut off by the cap.
- [x] A path outside the folder (`..`, absolute or symlinked out) is refused with a clear tool error.
- [x] `.gitignore` files (nested ones too) and `.git/` are skipped. A setting can turn that off.
- [x] The permission check treats the three as read-only, as `read` is. No prompt appears even at `ask`.
- [x] `shell: "bash"` runs commands through Git Bash. When Git Bash is not found, session start fails with a message saying what to install or set.
- [x] A tool turned off is absent from the request's tool definitions. The set stays fixed for the session (ADR-0006).
- [x] Tests:
  - fixture folders with nested `.gitignore` and an escaping path;
  - the cap;
  - no permission prompt;
  - Git Bash running a command (skipped when it is absent);
  - a tool turned off being missing from the first request.

## Comments

**What was built.**

- **Search tools**, one file each: `src/tools/grep.ts`, `find.ts`, `ls.ts`. Plain TypeScript, no binaries.
  - `grep { pattern, path?, glob?, ignoreCase?, context? }`: a JavaScript regex per line. Matches are `path:line: text`, context lines `path-line- text`, non-adjacent groups split by `--`. Paths are relative to the session's folder, with `/`, in sorted path order. Binary files (a NUL in the first 8000 bytes) and files over 5 MB are skipped; a line over 400 characters is shortened.
  - `find { pattern, path? }`: sorted paths, folders ending in `/`.
  - `ls { path? }`: one folder, `name/` for folders, `name  N bytes` for files, `name/ (link)` for a link to a folder, then `(N entries not shown: ignored by .gitignore, or .git)`.
  - Globs (the `find` pattern, the `grep` filter) go through `Bun.Glob`. A glob without `/` matches names at any depth (`*.ts`); one with `/` matches the path from the session's folder (`src/**/*.ts`). Backslashes are read as `/`.
- **The cap.** `CappedLines` (`src/tools/cap.ts`) collects lines up to the session's tool output cap, keeping 200 characters for a closing `[Output cut at the tool output cap: these are the first N lines|paths|entries; there are more. ...]`. The search stops there instead of reading the rest. The result's `details.capped` is true. The runner's `capResult` still applies after, as for every tool.
- **The `.gitignore` matcher**, exported for ticket 10's `@file` completion, in `src/tools/gitignore.ts` (and re-exported from `src/tools/index.ts`):
  - `new Gitignore(root)`: reads each folder's `.gitignore` lazily and keeps it.
    - `ignores(path, isDir)`: whether a path (relative to `root`, with `/`) is ignored, itself or through any folder on the way. Use this for one path.
    - `ignoresEntry(path, isDir)`: the same, given that its folder is not ignored; what a walk asks.
  - `parseGitignore(text, base?)` and `matchRules(rules, path, isDir)` for one file's rules.
  - `walkFolder(root, start, visit, { gitignore?, signal?, shallow? })` in `src/tools/walk.ts`: the walk the three tools share, skipping `.git` and ignored entries, in sorted path order, with `visit` returning false to stop. For `@file` completion this is likely the easier entry point. `globMatcher(pattern)` is there too.
- **Confinement.** `resolveInFolder` (`src/tools/context.ts`) now also resolves links: a path whose real location (or that of its nearest existing folder, for a file not yet written) is outside the session's folder is refused with `... is outside the session's folder: it leads out through a link.` That covers `read`, `write` and `edit` too. In a walk, links leading out are skipped silently, and links to folders are listed but never entered.
- **Permissions.** `grep`, `find` and `ls` join `read` in `NO_PERMISSION_NEEDED` (`src/permissions.ts`), one line. Ticket 04's `how: "read_only"` will apply to all four.
- **Settings.**
  - `TOOL_NAMES` gains `grep`, `find`, `ls` (keys `tools.grep` and so on, default on).
  - A new section `search: { gitignore: true }` (`search.gitignore`).
- **Tools on and off.** `createTools(context, { on, shell })` builds the tools the `tools` setting leaves on, in `TOOL_NAMES` order: read, write, edit, shell, grep, find, ls. The session builds them once in its constructor; the record's `session_start.tools` and every request carry that set.
- **The shell.**
  - `chooseShell(name)` (`src/tools/shell.ts`) gives a `ShellChoice { name, program, recorded, label }`. `session.shell` holds it.
  - `session_start.shell` stays `pwsh` / `powershell`, or is `bash`.
  - The shell tool's description says `PowerShell` or `Git Bash`; its `command` parameter says "PowerShell command" or "bash command". Git Bash runs `bash.exe -c <command>`.
  - **For ticket 02:** `{{shell}}` should be `session.shell.label` ("PowerShell" or "Git Bash"); the shell tool's description in `prompts/tools/shell.md` should carry the same, e.g. with a `{{shell}}` placeholder.
- **Finding Git Bash** (`findGitBash`, `src/tools/git-bash.ts`), in order:
  1. `QM_GIT_BASH` (a full path to `bash.exe`; when set, it is the only place looked);
  2. `git --exec-path` for the `git` on PATH, three folders up, then `bin\bash.exe`. On this machine that gives `D:\Program Files\GitClient\bin\bash.exe`;
  3. the registry, `HKLM`, then `HKCU\SOFTWARE\GitForWindows` `InstallPath`;
  4. `Git` under Program Files, Program Files (x86) and `%LOCALAPPDATA%\Programs`.

  The `bash` on PATH is never used on Windows, as it is often WSL's. Elsewhere it is.
- **Git Bash missing.** The session constructor throws a `ConfigError` naming the file that set `shell`: `the config file <path> has a "shell" that is "bash", but Git Bash was not found. Install Git for Windows (https://git-scm.com/downloads/win), set QM_GIT_BASH to the full path of its bash.exe, or set "shell" to "powershell".`
  - Being a `ConfigError`, it gets the handling the other config errors have: `qm run` prints it and exits before any record is written (`new Session` is now wrapped for this); `qm serve`'s routes answer 400 with `{ error, file }`; a Handoff start says the Handoff is not started.
  - When the shell tool is off, a missing Git Bash does not stop the session.
- **Tests.**
  - `test/search-tools.test.ts`, 19 tests at the `qm run` seam against the fake Anthropic provider, on a fixture project: nested `.gitignore` with `!`, an anchored `/build`, `node_modules/`, a `.git` folder, an escaping `..`, an absolute path and a junction out. Also the matcher's rules, the cap for each tool, no permission prompt at `ask`, `search.gitignore: false`, tools off, the PowerShell default, Git Bash running `tr` (skipped when absent) and Git Bash missing (via `QM_GIT_BASH` pointing nowhere).
  - `test/tools.test.ts`'s fixed-tool-set test now expects the seven tools.

**Decisions.**

- **Absolute paths** inside the session's folder are allowed, as `read` already allowed them. Absolute paths elsewhere are refused, as the ticket asks.
- **A path named explicitly** is searched even if `.gitignore` ignores it (`grep { path: "node_modules/pkg" }`), as ripgrep does. Entries below it are still filtered by the rules that apply.
- **The setting turns `.gitignore` off, not `.git/`.** `search.gitignore: false` stops reading `.gitignore` files; `.git` (folder or worktree file) is skipped always, since its contents are never what a search wants.
- **What is not read:** `.git/info/exclude` and the global excludes file. The rules are the project's, from its files. Matching ignores case on Windows and macOS, as Git for Windows does by default (`core.ignorecase`).
- **The tools stop at the cap themselves** rather than gather everything for `capResult` to throw away, so a search of a large tree cannot flood memory either. Their notice says what to narrow (path, glob, pattern).
- **Tool order**: the search tools come after the four existing ones, so the existing ones keep their place.
- **The `tools` schema** is typed as `Record<ToolName, Check>`, so `SettingKey` now names `tools.grep` etc. exactly.
- **README** updated: the settings example and what `shell`, `tools` and `search.gitignore` do.
