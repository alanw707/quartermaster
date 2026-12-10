# 01: Layered config and project files

**What to build:** One settings loader for the core. It merges three layers, later winning:
1. built-in defaults;
2. `~/.quartermaster/config.json` (or `QM_HOME`);
3. the session folder's `.quartermaster/config.json`.

It keeps the source of every value (`default`, `user`, `project`). The existing `warnings` and `handoff` settings move onto it. It becomes the only reader of `config.json`.

Every folder is trusted, so project files always apply. Their effect is recorded instead: `session_start` lists every project file the session used. `qm run` prints one line when any did.

**Blocked by:** None (can start immediately)

**Status:** todo

**Covers stories:** 9, 12, 13, 14

- [ ] Settings carry a default provider and model, permission level, shell, tools on/off, `warnings` and `handoff`. Each has a default and a source.
- [ ] A project value overrides a user value, which overrides the default, key by key. Nested objects merge, and arrays are replaced.
- [ ] Unknown keys are kept and reported once as a warning, not dropped. A malformed file is an error naming the file and position.
- [ ] `session_start` gains `projectFiles: string[]` (paths relative to the folder). It is empty when there is no `.quartermaster/`.
- [ ] `qm run` uses the default provider and model from settings when `--provider`/`--model` are left out. Flags still win.
- [ ] Tests against a temporary `QM_HOME` and project folder:
  - each layer overriding;
  - sources reported;
  - an unknown key kept and warned about;
  - `projectFiles` in the record;
  - the existing warnings and Handoff tests unchanged.
