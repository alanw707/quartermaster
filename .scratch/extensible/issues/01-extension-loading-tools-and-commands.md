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

**Status:** not started

**Covers stories:** 3–9, 51 (header)

- [ ] Fixture extensions under `test/fixtures/extensions/` (user, project, same-name replacement, folder form, throwing factory, async factory).
- [ ] An edited extension: the running session is unchanged and the next session imports the new file, with a new hash in `session_start`.
- [ ] An extension tool is called by the fake provider, its result recorded, and the requests verify.
- [ ] An extension command is listed by `GET /api/sessions/:id/commands` and run by `POST .../commands/:name`, and by `qm run`.
- [ ] `extensions.off` leaves an extension out, and it is not listed.
- [ ] The session header lists extensions (`qm run` and the page).

## Comments
