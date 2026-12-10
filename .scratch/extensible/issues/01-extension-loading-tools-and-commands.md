# 01: Extension loading, tools and commands

**What to build:**

- **Loading.** Each `*.ts`, `*.js` and `<dir>/index.{ts,js}` one level deep in `~/.quartermaster/extensions/`, then `.quartermaster/extensions/`, is loaded with `import()`. There is no build step: the compiled `qm.exe` imports TypeScript from disk.
  - A project extension replaces the user's of the same name.
  - `extensions.off` in config switches one off by name.
  - The import URL carries the file's hash, so an edited file is imported afresh by the next session only.
- **The factory.** The default export, sync or async, is called once per session in the `Session` constructor's start path, before `session_start` is written. A factory that throws stops the start, naming the file, as a bad `config.json` does. Registration closes once `session_start` is written.
- **Built-in extensions.** The repository gains `extensions/`, bundled into `qm.exe`, empty except for a fixture-sized example. Built-ins are listed with `layer: "builtin"`.
- **The API object (this ticket's part):**
  - `registerTool(tool, { core? })`, where `tool` has `name`, `label`, `description`, TypeBox `parameters`, `readOnly?` and `execute`;
  - `registerCommand(name, { description, argument?, whileBusy?, run })`;
  - `session` (id, folder, model), `paths` (home, project), and `record` for reading the session's events.
- **Tools.** Until ticket 02, an extension tool joins the session's tool set in full, after the built-ins. A read-only one is `readOnly` in the permission check.
- **Commands.** Registered commands join `COMMANDS` per session (`src/serve/composer-api.ts`), so the composer lists and runs them unchanged. `qm run` runs `/name` lines too.
- **Recorded.** `session_start.extensions: { name, path, layer, sha256 }[]`. Project extensions join `projectFiles`. `qm run`'s header and the app's session header list the extensions.
- **Types.** A `.d.ts` for the API is shipped beside `qm.exe` for editors.

**Blocked by:** none

**Status:** done

**Covers stories:** 3–9, 51 (header)

- [x] Fixture extensions under `test/fixtures/extensions/` (user, project, same-name replacement, folder form, throwing factory, async factory).
- [x] An edited extension: the running session is unchanged and the next session imports the new file, with a new hash in `session_start`.
- [x] An extension tool is called by the fake provider, its result recorded, and the requests verify.
- [x] An extension command is listed by `GET /api/sessions/:id/commands` and run by `POST .../commands/:name`, and by `qm run`.
- [x] `extensions.off` leaves an extension out, and it is not listed.
- [x] The session header lists extensions (`qm run` and the page).

## Comments

Built in `src/extensions.ts`; tests in `test/extensions.test.ts` (fixtures under `test/fixtures/extensions/`) and one page test in `test/ui-layout.test.ts`. All pass from source and against the compiled `qm.exe` (`QM_CLI=dist/qm.exe`).

- **Loading is a step before the constructor.** `import()` and an async factory must be awaited, and `new Session` must stay synchronous: `startFromHandoff` and `continueSession` write `started_from` / `session_resumed` under a claim. So every client calls `loadExtensions({ cwd, settings, model, sessionId })` first and passes the result as the now required `SessionOptions.extensions`. The compiler finds every caller. `noExtensions(id)` is for bare test sessions, and `startOptions(...)` in `src/serve/live-sessions.ts` does it for `LiveSessions.start`. The constructor takes the session id from it and calls `close()` once `session_start` is written.
- **Fresh imports on edit.** The import is `<path>?sha256=<hash>`, a plain path and not a `file:` URL, because Bun keys its module cache on a `file:` URL without its query. A folder extension's helper files are cached by their own path, so only `index.ts` is re-imported on an edit.
- **Built-ins** live in `extensions/index.ts` (`BUILTIN_EXTENSIONS`). The bundler cannot embed a file both as code and as text, so a built-in's hash is of `factory.toString()`.
- **The example built-in is off by default.** The default config has `extensions.off: ["example"]`. Like every list setting, a config's `extensions.off` replaces the list whole, so a config that sets it without `"example"` turns the example on. Tickets 07, 08 and 10 should drop the example from the defaults when they add real built-ins.
- **A clash refuses the start**, naming the file:
  - a tool named like a built-in or like another extension's tool;
  - a command named `handoff`, `end` or `exit`, or like another extension's command.

  An `ExtensionError` is a `ConfigError`, so `qm run` fails with its message and `qm serve` answers 400 `{ error, file }`.
- **Commands.** `commandsOf(live)` in `composer-api.ts` is the per-session list: Quartermaster's own, then the extensions' in load order. Ticket 06 appends skills there, where built-in and extension commands win. An extension command answers 200 `{ output? }`; one that throws answers 500 naming the extension. `qm run` runs a `/name args` line that names an extension command and prints what it returns. Any other `/` line is still sent as a message.
- **A continued session** loads its folder's extensions as they are now, so that a tool its record names is still registered. If the tool is gone, the session cannot continue, with the existing `UnusableRecord` message.
- **The API** also carries `Type` (TypeBox), because an extension in `~/.quartermaster` has no `node_modules` to import it from. `record.events()` reads the record file, which is empty until `session_start` is written.
- **Types.** `extensions/quartermaster-extension.d.ts` declares `@quartermaster/extension`. `bun run build` copies it to `dist/`. A type check in `test/extensions.test.ts` fails if the real API stops satisfying it.
- **Header.** `qm run` prints `Extensions: name (layer), ...`. `startFacts` (`GET /api/sessions/:id`) gains `extensions: { name, layer }[]`, rendered as `#extensions` by `StartFacts`.
