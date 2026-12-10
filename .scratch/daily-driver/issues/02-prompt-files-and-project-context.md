# 02: Prompt files and project context

**What to build:**

- **Nothing the model reads is hard-coded.** Built-in prompt texts move into `prompts/` in the repository and are bundled into `qm.exe`, like `prices/`:
  - `SYSTEM.md`;
  - `HANDOFF.md` (drafting instruction);
  - `HANDOFF-RULES.md` (rule-built template);
  - `tools/<name>.md` (tool descriptions).
- **Overrides.** A name resolves to `{ text, source }`, checking in order:
  1. `.quartermaster/prompts/`;
  2. `~/.quartermaster/prompts/`;
  3. the built-in file.

  `APPEND_SYSTEM.md` (user, then project) is added to the end of the system prompt.
- **Context.** `SYSTEM.md` fills placeholders for the OS, shell, folder, date and git branch, and `{{instructions}}` for the `AGENTS.md` files. Those are loaded from `~/.quartermaster/` and from each folder from the root down to the session's folder. `CLAUDE.md` is used where a folder has no `AGENTS.md`.
- **Fixed at start.** A session's texts are fixed when it starts and their sources recorded.
- **An ADR** for prompt files and layered config, recording that every folder is trusted.

**Blocked by:** 01

**Status:** done

**Covers stories:** 1–8, 10, 11, 14

- [x] `prompts/` holds today's exact texts, so a session with no overrides sends the same system prompt and tool descriptions as now (prove it with a request hash from before the change), apart from the new environment facts.
- [x] Placeholders: `{{os}}`, `{{shell}}`, `{{cwd}}`, `{{date}}`, `{{gitBranch}}` (empty outside a repository) and `{{instructions}}`. An unknown placeholder is left as written and warned about.
- [x] `AGENTS.md` order: user, then root-most folder down to the session's folder. Each is headed by its path in the prompt.
- [x] `session_start` records `prompts: { name: source }` and `instructionFiles: string[]`. The Inspector's system-prompt part shows them.
- [x] The Handoff drafting turn records its instruction's source and a hash of its text in place of the constant version. Old records still read.
- [x] Editing a prompt file during a running session does not change that session's requests.
- [x] Tests:
  - every override layer, and `APPEND_SYSTEM.md`;
  - `AGENTS.md`/`CLAUDE.md` discovery and order;
  - the first request as the fake provider received it;
  - every request of a session with overrides rebuilds and verifies.
- [x] ADR-0012: prompt files and layered config. Nothing the model reads is hard-coded, texts are fixed at session start, and every folder is trusted (the user's decision, with the effect made visible instead).

## Comments

**What was built.**

- `prompts/` in the repository: `SYSTEM.md`, `HANDOFF.md`, `HANDOFF-RULES.md` and `tools/{read,write,edit,shell}.md`. They are imported `with { type: "text" }` in `src/prompts.ts`, so `bun run build` embeds them: the test suite's prompt tests pass against `dist/qm.exe` (`QM_CLI`) with nothing beside it. `src/text-modules.d.ts` types `*.md` imports.
- `src/prompts.ts`: resolution, `AGENTS.md` discovery, environment facts, placeholders, and `sessionPrompts`, the one call that resolves everything a session reads.
- The runner resolves the texts once in the `Session` constructor (`session.prompts`) and never reads a prompt file again. `SYSTEM_PROMPT` and `HANDOFF_INSTRUCTION` are gone. The tool modules no longer hold their descriptions: they build an `UndescribedTool` (everything but `description`), and `describeTools` adds the session's `tools/<name>.md` texts. Parameter descriptions stay in code, as the spec says.
- `session_start` gains:
  - `prompts: { [name]: source }` for every prompt file used (an absolute path, or `builtin`);
  - `appendSystem: string[]`, the `APPEND_SYSTEM.md` paths added, user then project;
  - `instructionFiles: string[]`, in prompt order;
  - `settings`, the settings values in effect (story 10's "settings fixed at start", which ticket 01 left to this ticket; their sources are not recorded);
  - and its `projectFiles` now also lists each project prompt file used (`.quartermaster/prompts/SYSTEM.md`, `.quartermaster/prompts/tools/read.md`, `.quartermaster/APPEND_SYSTEM.md`).
- The Handoff: the drafting `user_message` carries `instruction: { source, hash }` (hash `sha256:<hex>` of the text sent) in place of `instructionVersion`; so does the `handoff` event, and a rule-built one also `template: { source, hash }`. `Handoff.instructionVersion: number` became `Handoff.instruction: InstructionRef`, which is `{ source, hash }` or, read from an older record, `{ version: 1 }` (`instructionOf(event)` reads either). `handoff_drafting` on `qm serve` sends the session's own instruction text. `ruleBuiltHandoff(events, template?)` fills `HANDOFF-RULES.md`.
- The Inspector: `GET /api/sessions/:id/requests/:n` carries `promptSources: { prompts, appendSystem, instructionFiles }` (null for older records; `promptSourcesOf(events)` in `inspect.ts`). The page lists them under the system-prompt part (`SYSTEM.md`, `APPEND_SYSTEM.md` files, each instruction file) and under the tool-definitions part (each `tools/<name>.md`), in a `#sources` list.
- `qm run` prints a warning line per unknown placeholder at session start, beside the settings notices.
- `test/prompts.test.ts` (10 tests over `qm run` and `qm serve`), one Playwright test for the Inspector's sources, the existing Handoff tests moved from the version to `{ source, hash }`. `GLOSSARY.md` gains **Prompt File** and **Instruction File**; ADR-0012 is written.

**Proof the texts did not change.** Before any change, a session saying "hello" to `claude-sonnet-4-5` sent a first request hashing `cc3b9a72…`, with tool definitions hashing `61f275bf…`, and the drafting instruction hashed `9a4aa24e…`. The first test checks the new tool definitions hash the same, and that the new first request, with the old one-line system prompt put back in place of the new one, hashes to `cc3b9a72…` byte for byte. The new system prompt is that line, then the environment facts, then the instruction files. The Handoff tests check the drafting instruction's recorded hash is `9a4aa24e…`, and the existing rule-built tests pass unchanged against the template.

**The API tickets 03 and 12 use** (`src/prompts.ts`).

- `sessionPrompts({ cwd, shell, tools, now? }): SessionPrompts`. Reads every file afresh; the runner calls it once, and the prompt preview (ticket 12) can call it for any folder. `shell` is the shell tool's program (`session_start.shell`); `tools` the tool names in order. `SessionPrompts`:
  - `systemPrompt: string`, exactly as sent;
  - `system: PromptText` (`SYSTEM.md`, unfilled) and `appendSystem: PromptText[]`;
  - `instructions: { path, text, layer: "user" | "folder" }[]`;
  - `environment: { os, shell, cwd, date, gitBranch }`;
  - `tools: Record<toolName, PromptText>`, each tool's description;
  - `handoff`, `handoffRules: PromptText`;
  - `sources: Record<name, source>` (what `session_start.prompts` records);
  - `projectFiles: string[]`, `notices: string[]` (warning lines, unknown placeholders).
- `resolvePrompt(name, cwd?): PromptText`, where `PromptText` is `{ name, text, source, layer: "builtin" | "user" | "project" }`. `source` is an absolute path or `"builtin"`. Without `cwd` the project layer is skipped. Throws for a name with no built-in.
- Also: `BUILTIN_PROMPTS` (name → bundled text), `toolPromptName(tool)` (`tools/<tool>.md`), `userPromptsDir()`, `projectPromptsDir(cwd)`, `appendSystemFiles(cwd)`, `findInstructionFiles(cwd)`, `fillPlaceholders(template, values, unknown?)`, `unknownPlaceholders(text, names)`, `gitBranchOf(cwd)`.
- **A new tool** takes two edits: add `prompts/tools/<name>.md` with its description, and import it into `BUILTIN_PROMPTS`. Its module returns an `UndescribedTool` (from `tools/context.ts`) and is added to `undescribedTools` in `tools/index.ts`. `createTools(context, choices, describe)` is the two steps in one. A tool with no built-in file makes `resolvePrompt` throw at session start.
- **The shell:** `{{shell}}` is the session's `ShellChoice.label` ("PowerShell" or "Git Bash"), in `SYSTEM.md` and in tool descriptions (see the integration note below).

**Decisions.**

- **Where `APPEND_SYSTEM.md` lives:** beside `config.json`, in `~/.quartermaster/` and `.quartermaster/`, not in `prompts/`. It replaces nothing, so it does not belong with the files that do. It may use the same placeholders as `SYSTEM.md`. Each is added after a blank line; an empty one adds nothing.
- **Sources are absolute paths** in `session_start.prompts`, `appendSystem` and `instructionFiles`, so the Inspector says exactly which file. `projectFiles` keeps ticket 01's relative form.
- **Text normalisation:** for every prompt and instruction file, built-in included, a byte-order mark is dropped, `\r\n` becomes `\n` and trailing line breaks are removed. So a file saved by a Windows editor sends the same text as the built-in, and the built-in files can end in a newline. Instruction files are also trimmed, and an empty one is left out (not loaded, not listed).
- **An empty placeholder removes its line.** A line whose placeholders are all known and all empty is left out. That is how `- Git branch: {{gitBranch}}` disappears outside a repository (story 3: "when there is one") and an empty `{{instructions}}` leaves no blank tail. The same rule makes `HANDOFF-RULES.md` reproduce the old rule-built text exactly: an empty section is its heading alone. Values are never searched for placeholders, so an `AGENTS.md` containing `{{cwd}}` is sent as written.
- **Unknown placeholders** are left as written and warned about once, at session start, in `qm run`'s header (`qm: warning: the prompt file <path> has a placeholder Quartermaster does not know, left as written: {{colour}}`). This applies to `SYSTEM.md` and `APPEND_SYSTEM.md` (the system placeholders) and `HANDOFF-RULES.md` (`{{goal}}`, `{{doneSoFar}}`, `{{files}}`). `HANDOFF.md` and tool descriptions take no placeholders and are sent as written. `qm serve` sessions do not show the notices yet; they are in `SessionPrompts.notices` for ticket 12's preview.
- **Instruction files.** Each goes into `{{instructions}}` as `# Instructions from <path>`, a blank line, then its text, with files separated by blank lines. The user's file is `~/.quartermaster/AGENTS.md` (or `CLAUDE.md`), the same rule as any folder. A file reached twice (a session inside the Quartermaster home) is listed once.
- **Environment facts.**
  - `{{os}}` is `os.version() (os.release())`, e.g. `Windows 11 Pro (10.0.26300)`.
  - `{{date}}` is the local date, `YYYY-MM-DD`.
  - `{{gitBranch}}` is read from `.git/HEAD`, following a worktree's `.git` file, without running git: it is the branch name, `detached at <short hash>` when detached, and empty outside a repository.
- **A session inside the Quartermaster home's parent** reads `prompts/` once, as the user's, as ticket 01 does for `config.json`.
- **Handoff template recorded.** A rule-built `handoff` event also records `template: { source, hash }`, so its template is as traceable as the drafting instruction (story 11).
- **Tests and time zones.** `bun test` runs in UTC, so the tests ask a child process for the local date. They also allow for instruction files in folders above the temporary folder: these are read from what the record lists, and the tests' own files are checked to come last, in order.

**Integration with tickets 01, 03, 04, 05, 06 and 07** (merged from `milestone-4-daily-driver` at `6e31ce0`).

- **Ticket 03 (tools, shell setting).**
  - All seven tool descriptions are prompt files. `grep`, `find` and `ls` were taken from ticket 03's code word for word.
  - The search tools also return an `UndescribedTool`. The split is now `undescribedTools(context, { on, shell })`, then `describeTools`; `createTools(context, choices, describe)` does both.
  - `tools/shell.md` reads `Run a command in {{shell}} in the session's folder ...`. Tool descriptions take the environment placeholders (`TOOL_PLACEHOLDERS`: all but `{{instructions}}`), with unknown ones warned about.
  - `{{shell}}` is `session.shell.label` everywhere ("PowerShell" or "Git Bash"). `describeShell` is gone, so the system prompt now says `- Shell: PowerShell`.
  - `SessionPrompts` gains `toolDescriptions` (filled, as sent), beside `tools` (the files).
  - With the default shell, the first four tools still hash as before ticket 02 (`61f275bf…`), once the provider's cache marker is moved back from `ls` to `shell`. So does the whole first request, with the old system prompt and those four tools (`cc3b9a72…`). The first prompt test checks both.
- **Ticket 06 (continuing).**
  - A continued session never re-resolves what it sends: it keeps `recorded.systemPrompt` and the recorded tool definitions, byte for byte.
  - `session.prompts` is `SessionPrompts | undefined`: undefined for a continued session.
  - The Handoff reads `session.handoffPrompts` (`{ handoff, handoffRules }`). For a continued session these are resolved when it is continued, as they are not in the record.
  - `session_resumed` stays bare, as ticket 06's tests require. Which instruction or template a continued session's Handoff used is still traceable from the drafting turn's and the `handoff` event's `{ source, hash }`.
  - A new test checks a continuation after the prompt files changed.
  - `SYSTEM_PROMPT` is gone.
- **Ticket 04 (permission rules).** `projectFiles` lists, in order: `config.json`, then `permissions.json`, then the prompt files.
- **Ticket 07 (Preact page).** The Inspector's sources moved into `ui/views/inspector.tsx`, as a `Sources` component under the part view. The Playwright test passes unchanged.
