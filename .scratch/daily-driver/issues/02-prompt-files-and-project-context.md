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

**Status:** todo

**Covers stories:** 1–8, 10, 11, 14

- [ ] `prompts/` holds today's exact texts, so a session with no overrides sends the same system prompt and tool descriptions as now (prove it with a request hash from before the change), apart from the new environment facts.
- [ ] Placeholders: `{{os}}`, `{{shell}}`, `{{cwd}}`, `{{date}}`, `{{gitBranch}}` (empty outside a repository) and `{{instructions}}`. An unknown placeholder is left as written and warned about.
- [ ] `AGENTS.md` order: user, then root-most folder down to the session's folder. Each is headed by its path in the prompt.
- [ ] `session_start` records `prompts: { name: source }` and `instructionFiles: string[]`. The Inspector's system-prompt part shows them.
- [ ] The Handoff drafting turn records its instruction's source and a hash of its text in place of the constant version. Old records still read.
- [ ] Editing a prompt file during a running session does not change that session's requests.
- [ ] Tests:
  - every override layer, and `APPEND_SYSTEM.md`;
  - `AGENTS.md`/`CLAUDE.md` discovery and order;
  - the first request as the fake provider received it;
  - every request of a session with overrides rebuilds and verifies.
- [ ] ADR-0012: prompt files and layered config. Nothing the model reads is hard-coded, texts are fixed at session start, and every folder is trusted (the user's decision, with the effect made visible instead).
