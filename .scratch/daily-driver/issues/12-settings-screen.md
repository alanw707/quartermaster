# 12: The Settings screen

**What to build:** A Settings screen that edits the same files the engine reads, never storing a setting anywhere else. It has these sections:
- **General:** every setting, showing the value in effect and its source (`default`, `user` or `project`, for a chosen folder). It can set a value at the user or project layer, or clear one.
- **Prompts:**
  - the exact system prompt and tool definitions a new session in a chosen folder would get, each part labelled with its source file;
  - opening a source in the editor;
  - copying a built-in file to the user or project layer to change it.
- **Permissions:** user and project "always allow" rules, each removable.
- **Network:** the network log, newest first.

Project-sourced values, prompts and rules are visibly marked.

**Blocked by:** 02, 03, 04, 05, 08

**Status:** done

**Covers stories:** 15, 21, 26, 44–46

- [x] Routes:
  - config read (merged, with sources);
  - config write (one key, at one layer);
  - prompt preview (`?cwd=`);
  - prompt copy;
  - permission rules list and delete.
- [x] A write keeps the file's other keys and formatting where it can (2-space JSON), and refuses a value of the wrong type with the reason.
- [x] A hand edit to a config file shows on the screen's next load. Nothing is cached across loads.
- [x] The prompt preview equals the first request's system prompt and tools for a session then started in that folder (test it byte for byte).
- [x] Playwright tests:
  - changing a setting writes the file and shows its new source;
  - a project value marked as such;
  - the preview matching a real first request;
  - removing a rule;
  - the network log listing a login's calls.

## Comments

**2026-12-09, done.** New: `test/serve-settings.test.ts` (6 tests over HTTP) and `test/ui-settings.test.ts` (the 5 Playwright tests the ticket lists, added to `bun run test:ui`).

### What was built, where

**Core.**
- `src/settings.ts` gains the writer, beside the loader (still the only reader of `config.json`):
  - `writeSetting(file, key, value | undefined)` sets one dotted key in one file, or clears it (`undefined`);
  - `settingProblem(key, value)`, the loader's own check for one key;
  - `isSettingKey`, `valueAt(json, key)`, `defaultOf(key)`;
  - `readConfig(file)` is now exported.
- `src/prompt-preview.ts` (new):
  - `previewPrompts(cwd)` builds the system prompt and tool definitions as the Session constructor does for a new session: the folder's settings choose the shell and the tools on, `sessionPrompts` resolves the texts, `describeTools` + `toolDefinitions` give the definitions.
  - `promptFiles(cwd)`, and `copyBuiltinPrompt(name, layer, cwd?)`.
- `src/serve/settings-api.ts` (new): the routes below, registered in `server.ts`.

**Page.**
- `ui/views/settings.tsx`: the screen, with a project-folder box (recent folders offered; the most recent is chosen at first) and four sections: General, Prompts, Permissions, Network.
- `ui/state/settings.ts`: the chosen folder and section, nothing else.
- Route `{ view: "settings" }` in `state/route.ts` and `app.tsx`.
- `components/sidebar.tsx`: a footer (`.sidebar-footer`) with a **Settings** button, pinned to the sidebar's bottom.
- `style.css`: the `.source` badges and `.from-project` marks.

### Routes

All under the usual token and Host/Origin checks. `cwd` is a full path to an existing folder (else 400); without it only the user's layer applies. A config or rule file that cannot be used answers 400 `{ error, file }`.

- `GET /api/config[?cwd=]` → `{ cwd, files: { user, project? }, exists: { user, project? }, settings: [...], unknown, notices }`.
  - Each entry of `settings`, in `SETTING_KEYS` order: `{ key, value, source, layers: { default, user?, project? }, input }`.
  - `layers` holds each file's own value, present only where the file sets it.
  - `input` says how the page edits the value:
    - `{ kind: "choice", choices }` for `provider` (null first), `permissionLevel`, `shell` and every boolean;
    - `{ kind: "text" }` for `model` (empty is null);
    - `{ kind: "json" }` for the rest.
- `POST /api/config`:
  - `{ key, layer: "user" | "project", cwd?, value }` sets one key at one layer;
  - `{ key, layer, cwd?, clear: true }` removes it.
  - Answers the new `GET /api/config` body.
  - 400 for an unknown key, a project layer without `cwd`, no `value`, or a wrong value: `"shell" cannot be "zsh": it is not a shell (powershell, bash)` (with `key`).
- `GET /api/prompts/preview?cwd=` → `{ cwd, systemPrompt, tools: [{ name, description, parameters }], system, appendSystem, instructions: [{ path, layer }], environment, toolSources: { [tool]: { name, source, layer } }, files: [{ name, source, layer, user: { path, exists }, project: { path, exists } }], projectFiles, notices }`. 400 without `cwd`.
- `POST /api/prompts/copy` `{ name, layer, cwd? }` copies a built-in prompt file to `QM_HOME/prompts/<name>` or `.quartermaster/prompts/<name>`.
  - 201 `{ file }`.
  - 409 `{ error, file }` when the file is there already; it is never overwritten.
  - 400 for a name with no built-in.
- `GET /api/permission-rules[?cwd=]` → `{ cwd, files, rules: [{ tool, prefix?, source, file }] }`, the user's rules first.
- `DELETE /api/permission-rules` `{ tool, prefix?, source: "user" | "project", cwd? }` removes the rule (every copy) from that layer's file, keeping its other keys.
  - Answers the new list.
  - 404 when the file does not have it; 400 for a rule `ruleProblem` refuses.
- `POST /api/files/open` `{ path, cwd? }` opens a file in the system's app for it.
  - The file must be one Settings shows for `cwd` (config, rule and `APPEND_SYSTEM.md` files of both layers, every prompt file's user and project path, the instruction files) and must exist; anything else is 404.
  - Answers `{ opened }`.
- The network section uses ticket 05's `GET /api/network`, paged with "Older calls".

### Decisions

- **Opening a source "in the editor"**: both ways.
  - Every path shown has **Open** and **Copy path** buttons.
  - Open goes to `POST /api/files/open`, which starts the system's default app for the file: `explorer.exe <file>` on Windows, `open` on macOS, `xdg-open` elsewhere. It is not waited for. `QM_OPEN_COMMAND` (a command line; the file is added as the last argument) replaces it, which is how the test checks it.
  - The route is limited to the files the screen lists, so the page cannot open an arbitrary path.
  - `$EDITOR` is not used: a terminal editor started by `qm serve` would have no terminal.
  - Whether `explorer.exe` opens a `.md` with no app set is for ticket 13's click-through.
- **Writing.**
  - The file is re-serialised as 2-space JSON with a final newline, through a temporary file and a rename. Other keys, unknown ones included, keep their values and order.
  - A section is made when needed, and a section emptied by a clear is removed. Clearing from a missing file creates nothing.
  - What is not kept: comments (JSON has none), other indentation, `\r\n`, a byte-order mark.
  - The check is the loader's own (`SCHEMA`), so the screen and `qm run` never disagree on what is valid.
  - The page parses a `json` input before sending and says so if it is not JSON.
- **Nothing cached.** Each section fetches when shown, and the routes read the files on every request. The page keeps only the chosen folder and section.
- **The preview** is built by `previewPrompts`, a short mirror of the Session constructor's new-session branch (settings → shell → tools → `sessionPrompts` → definitions). The runner was not refactored, to stay out of the parallel tickets' way.
  - Two tests hold it to a real session started in the same folder with the fake provider. Each covers every prompt layer, an instruction file, `APPEND_SYSTEM.md` and a tool turned off.
  - The system prompt equals the first request's, byte for byte.
  - The tool definitions equal `session_start.tools` byte for byte. That is what every request is rebuilt and verified from.
  - On the wire, the Anthropic format reshapes each definition (`input_schema`, its own key order, `eager_input_streaming`). There the names and descriptions are compared byte for byte, and the schemas deeply.
- **What is marked as the project's.**
  - Every value, prompt file and rule whose source is `project` gets an orange `project` badge, and its row a left bar (`.from-project`).
  - Instruction files from the session's folders (`layer: "folder"`) are marked the same way.
- **A copy is the built-in text**, as bundled, never the text currently in effect. Changing a user override for a project is done by opening the user's file.
- **The sidebar footer** holds only Settings. Ticket 11's Providers entry can join it.
