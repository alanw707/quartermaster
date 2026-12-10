# 01: Layered config and project files

**What to build:** One settings loader for the core. It merges three layers, later winning:
1. built-in defaults;
2. `~/.quartermaster/config.json` (or `QM_HOME`);
3. the session folder's `.quartermaster/config.json`.

It keeps the source of every value (`default`, `user`, `project`). The existing `warnings` and `handoff` settings move onto it. It becomes the only reader of `config.json`.

Every folder is trusted, so project files always apply. Their effect is recorded instead: `session_start` lists every project file the session used. `qm run` prints one line when any did.

**Blocked by:** None (can start immediately)

**Status:** done

**Covers stories:** 9, 12, 13, 14

- [x] Settings carry a default provider and model, permission level, shell, tools on/off, `warnings` and `handoff`. Each has a default and a source.
- [x] A project value overrides a user value, which overrides the default, key by key. Nested objects merge, and arrays are replaced.
- [x] Unknown keys are kept and reported once as a warning, not dropped. A malformed file is an error naming the file and position.
- [x] `session_start` gains `projectFiles: string[]` (paths relative to the folder). It is empty when there is no `.quartermaster/`.
- [x] `qm run` uses the default provider and model from settings when `--provider`/`--model` are left out. Flags still win.
- [x] Tests against a temporary `QM_HOME` and project folder:
  - each layer overriding;
  - sources reported;
  - an unknown key kept and warned about;
  - `projectFiles` in the record;
  - the existing warnings and Handoff tests unchanged.

## Comments

**What was built.** One settings loader, `src/settings.ts`, now the only reader of `config.json`. `warnings` and `handoff` moved onto it: `loadWarningSettings`, `loadHandoffSettings`, `readConfigSection` and `configPath` are gone. `warnings.ts` and `handoff-settings.ts` keep only their types, defaults and logic. `TurnWarnings` now takes its settings as an argument and no longer reads them on its own.

Also new:
- `src/json-position.ts`, which finds the line and column where a JSON text goes wrong, since `JSON.parse` does not say;
- `qm config`;
- `test/settings.test.ts`, 17 tests over `qm run`, `qm config` and `qm serve`.

The existing warnings and Handoff tests pass unchanged.

**The API later tickets use (02, 03, 04, 12).**

- `loadSettings(cwd?: string): LoadedSettings`.
  - Reads the files afresh on every call. Nothing is cached, as ticket 12 needs.
  - Without `cwd`, it reads only the defaults and the user file. The suggestions route uses this, since its sessions span folders.
  - Throws `ConfigError` (`.file`; message `the config file <path> ...`) for:
    - invalid JSON: `is not valid JSON at line L, column C: <reason>`;
    - a file that is not an object;
    - a value of the wrong kind: `has a "<key>" that ...`.
- `LoadedSettings`:
  - `settings: Settings`:
    - `provider`: `ProviderName | null`;
    - `model`: `string | null`;
    - `permissionLevel`;
    - `shell`: `"powershell" | "bash"`;
    - `tools`: `Record<ToolName, boolean>`;
    - `warnings`;
    - `handoff`.
  - `sources: Record<SettingKey, "default" | "user" | "project">`, keyed by every leaf's dotted key: `provider`, `tools.shell`, `warnings.turnCost`, `handoff.autoContinue` and so on.
  - `files: { user, project? }`: each layer's path, whether or not the file exists.
  - `projectFiles: string[]`: `[".quartermaster/config.json"]` when the folder has one.
  - `unknown: { key, value, source, file }[]`: unknown keys, kept with their values.
  - `notices: string[]`: one warning line per file with unknown keys.
- Also exported:
  - `SETTING_KEYS`: every leaf key, in order;
  - `DEFAULT_SETTINGS`, `TOOL_NAMES`, `SHELLS`;
  - `userConfigPath()`, `projectConfigPath(cwd)`, `PROJECT_FOLDER`;
  - `projectFileName(...parts)`: a path in the form `session_start.projectFiles` uses, such as `.quartermaster/prompts/SYSTEM.md`, with forward slashes.
- **Adding a setting** (ticket 03's tools, ticket 04's `yolo`) takes three edits:
  1. add a leaf to `SCHEMA` in settings.ts: a check that returns what is wrong, or undefined;
  2. add its type to `Settings`;
  3. add its default to `DEFAULT_SETTINGS`.

  The new setting gets a key and a source with no further work.
- **The session.**
  - `SessionOptions.settings?: LoadedSettings`. `qm run` passes the settings it loaded. Otherwise `new Session` loads them from `cwd`, before anything is recorded.
  - `session.settings` holds them.
  - `session.projectFiles` is the list written to `session_start.projectFiles`. Tickets 02 (prompt files) and 04 (`permissions.json`) should add the project files they use to that list before the constructor appends `session_start`.
  - `qm run` prints its `Project files: ...` line from `session.projectFiles`, so files added by later tickets show there too.

**Decisions.**

- **What counts as one value.** Each key in the schema is either a section or a leaf:
  - a section is an object of settings, merged key by key;
  - a leaf is replaced whole.

  `warnings.turnCost` is one leaf, a map of amounts by unit, so a layer that sets it replaces the whole map. That keeps today's meaning: `{ "turnCost": {} }` turns the cost warning off, which an existing test relies on. No setting is an array yet. An array is a leaf, so it is replaced, as the ticket says.
- **Errors are per file.** Each layer is checked on its own, so the error names the file that holds the bad value. Messages keep their old wording: `the config file <path> has a "handoff.contextShare" that is not ...`.
- **Unknown keys** are kept in `unknown` with their values and reported once per session:
  - `qm run` prints one line with the session header: `qm: warning: the config file <path> has settings Quartermaster does not know, kept and with no effect: "a", "b.c"`;
  - `qm config` lists them.

  A section given a value that is not an object (`"handoff": 0.8`) is still an error, as before.
- **Default provider and model.** Flags win.
  - The settings' `model` is used only when no provider is set, or when the provider in effect is the settings' `provider`. So `--provider anthropic` with `{ "provider": "copilot", "model": "gpt-4.1" }` asks for `--model` instead of sending a Copilot model id to Anthropic.
  - With neither flag nor setting, the error names `config.json`.
  - When `--permissions` is left out, `qm run` uses `permissionLevel` from the settings.
- **`shell` and `tools`** are carried, checked and reported, but do not change a session yet. Applying them is ticket 03's work (the shell tool and the tool set). Until then, the record's `shell` and the tool definitions are unchanged.
- **The project folder is the session's folder only.** There is no walk up to parents or the git root, as the ticket says. If the session's folder is the one holding the Quartermaster home, `.quartermaster/config.json` *is* the user file. It is then read once, as `user`, and not listed as a project file.
- **`qm config`** shows sources at the `qm run` seam, so they can be seen and tested before ticket 12 brings the serve route and the Settings screen. Its output (`key  value  (source)`) is for people, not a stable format.
- **`qm serve`.**
  - Sessions started from the app load the settings for their `cwd`, so project files apply and are listed there too.
  - Any route that throws a `ConfigError` answers 400 with `{ error, file }` (in `router.ts`).
  - Preselecting the app's default provider and model is for tickets 08 and 12.
- **Starting from a Handoff** (`qm run --from`, auto-continue) loads the settings of the Handoff's folder when the new session starts. A broken file there leaves the Handoff unstarted, with the usual "start it later" line.
- **Setting values are not recorded.** Story 10 asks for settings fixed at start and written into the record; that belongs with ticket 02's "fixed at start". The warnings and Handoff values already show in the record through their effects: `warning` events carry their thresholds.
- **Byte-order marks.** A UTF-8 byte-order mark at the start of a config file is ignored, since Windows editors write one.
