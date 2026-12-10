# Prompt files and layered config; every folder is trusted

Nothing the model reads is hard-coded. The system prompt (`SYSTEM.md`), the Handoff drafting instruction (`HANDOFF.md`), the rule-built Handoff template (`HANDOFF-RULES.md`) and each tool's description (`tools/<name>.md`) are files. The built-in ones live in `prompts/` in the repository and are bundled into `qm.exe`. A file of the same name in `~/.quartermaster/prompts/` replaces one for the user, and one in a project's `.quartermaster/prompts/` replaces it for that project. `APPEND_SYSTEM.md` in `~/.quartermaster/` and then in `.quartermaster/` is added to the end of the system prompt. Settings are layered the same way: built-in defaults, then `~/.quartermaster/config.json`, then `.quartermaster/config.json`, the later winning key by key.

`SYSTEM.md` fills a few placeholders with facts about the session (`{{os}}`, `{{shell}}`, `{{cwd}}`, `{{date}}`, `{{gitBranch}}`) and `{{instructions}}` with the `AGENTS.md` files: the user's, then each folder's from the filesystem root down to the session's folder, `CLAUDE.md` where a folder has no `AGENTS.md`, each headed by its path.

A session's texts and settings are fixed when it starts. They are resolved once, and `session_start` records where each came from: each prompt file's path or `builtin`, the `APPEND_SYSTEM.md` files and the instruction files. The texts themselves are already in the record, as the content-addressed system prompt and tool definitions of every request (ADR-0003). The Handoff drafting turn names its instruction by source and SHA-256 rather than a hand-kept version number.

Every folder is trusted. A project's `.quartermaster/` files (config, prompts, permission rules) and its `AGENTS.md` files always apply, with no prompt asking whether to trust the folder. This is the user's decision (2026-12-09): stopping to ask in every new folder or freshly cloned repository costs more, in a tool used all day by one person on their own machine, than it protects. The effect is made visible instead of gated: `session_start` lists every project file used, `qm run` prints them in the session header, the Inspector shows the source of every part of the system prompt and tool definitions, and Settings marks every value that comes from the project.

## Considered Options

- **Keep the texts in code.** Rejected: the user cannot read what the model is told without reading the source, nor change it without a rebuild.
- **Read prompt files on every request.** Rejected: editing a file mid-session would change the system prompt or tools under a running session, breaking the prompt cache (ADR-0006) and making the record's texts disagree with the files they came from.
- **A trust prompt per folder, as other coding agents have.** Rejected by the user, as above. The risk it guarded against (a cloned repository's instructions steering the model) is answered by showing every project file a session used, so its effect is never hidden.

## Consequences

Changing a prompt file affects only sessions started afterwards. Old records verify unchanged: verification rebuilds each request from the blocks in the record, never from the prompt files. A repository can change what the model is told without the user being asked; the user sees it in the session header, the record and the Inspector. A placeholder Quartermaster does not know is left as written and warned about at start; a line whose placeholders all come out empty is left out, so `- Git branch: {{gitBranch}}` vanishes outside a repository. Prompt texts have their line endings made `\n` and trailing line breaks removed, so a file saved by a Windows editor sends the same text as the built-in.
