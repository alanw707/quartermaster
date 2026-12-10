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

**Status:** not started

**Covers stories:** 13–17

- [ ] Fixture skills in all four folders, including a clash, an invalid name, a missing description and a command-only skill.
- [ ] The first request's system prompt lists the right skills, in order.
- [ ] `read` reads a user skill's file outside the session folder; `read` of a sibling of the skills folder is refused.
- [ ] Argument expansion table tests.
- [ ] `/name args` from the composer and from `qm run`.

## Comments
