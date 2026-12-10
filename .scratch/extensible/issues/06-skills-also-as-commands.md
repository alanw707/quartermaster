# 06: Skills, also as commands

**What to build:**

- **Discovery** at session start, recursively, of folders holding `SKILL.md` in project `.agents/skills/`, project `.quartermaster/skills/`, `~/.quartermaster/skills/` and `~/.agents/skills/`. The first found wins a name clash, with a warning.
  - **Frontmatter** per Agent Skills: `name` is lowercase with hyphens and 64 characters at most; `description` is required and 1024 characters at most.
  - **Optional fields:** `argument-hint` and `disable-model-invocation`.
  - An invalid skill is warned about and skipped.
- **`{{skills}}`** in `SYSTEM.md` lists `- name: description (path)` for each skill not marked command-only. It is fixed at start, and the paths and hashes are in `session_start.skills`. The default `SYSTEM.md` gains the placeholder and one line on how to use skills.
- **`read` access.** The `read` tool may read inside each listed skill folder, as read-only as ever.
- **Commands.** Every skill joins `COMMANDS` per session, with `argument: argument-hint`. Built-in and extension commands win a name clash, with a warning.
  - **Running one:** the body expands with Pi's syntax (`$1`, `$@`, `$ARGUMENTS`, `${@:N}`, `${@:N:L}`, `${1:-default}`, shell-style quoting). A body with no placeholder gets `\n\nUser request: <args>` when there are arguments.
  - **Recorded:** a `user_message` with `typed` and `skill: { name, source, hash }`.
- **The prompt preview** (Settings' Prompts tab) includes `{{skills}}`.

**Blocked by:** none

**Status:** done

**Covers stories:** 13–17

- [x] Fixture skills in all four folders, including a clash, an invalid name, a missing description and a command-only skill.
- [x] The first request's system prompt lists the right skills, in order.
- [x] `read` reads a user skill's file outside the session folder; `read` of a sibling of the skills folder is refused.
- [x] Argument expansion table tests.
- [x] `/name args` from the composer and from `qm run`.

## Comments

- **Done (2026-12-09).** `src/skills.ts` does discovery, frontmatter, `{{skills}}`, Pi's argument expansion and the `user_message` note. `Session` (runner.ts) finds the skills once, at start, and gives them to `sessionPrompts`. It also gives every skill's folder to the `read` tool (`ToolContext.readRoots`, `resolveForRead`), and records `session_start.skills` as `{ name, path, hash, commandOnly? }`. Commands: `Session.skills` holds the skills that are commands, and `Session.runSkill(name, args, typed)` runs one. `qm run` runs `/name args` for those. The composer's list is per session (`sessionCommands(live)` in composer-api.ts): the built-in commands, then the skills. A skill command answers `202 { turn: "started" }` and carries `sendsMessage: true`, so the page shows what was typed, as Send does. Tests: `test/skills.test.ts` (the expansion table, frontmatter, discovery), `test/skills-session.test.ts` (first request, `read`, `qm run`, the composer API, the preview, a continued session) and a Playwright test in `test/ui-composer.test.ts`. The fixtures are in `test/fixtures/skills/`.
- **Decisions.**
  - The user's `~/.agents/` can be moved with `QM_AGENTS_HOME`. The harness sets it, so no test reads the real one.
  - A built-in command name, `handoff`, `end` or `exit` (`BUILTIN_COMMANDS`), shadows a skill in every client, so a skill means the same in `qm run` and in the app. After the merge with ticket 01, extension command names join that list in the runner, and the composer's `commandsOf(live)` lists built-in, then extension, then skill commands.
  - `read` may read inside the folder of every skill found, command-only ones included. A command-only skill's body may point to its own files. A continued session also gets the folders recorded in its `session_start`.
  - Project skills are listed in `projectFiles` (ADR-0012).
  - `{{skills}}` is a line break, then one line per skill, each ending in a line break. That way the default `SYSTEM.md`'s heading line drops out when there are no skills, and the system prompt is byte for byte what it was.
  - The composer route rebuilds `typed` as `/name args`, from the argument after trimming. `qm run` records the line exactly as typed.
