# Dedicated tools, not one shell tool

Quartermaster keeps its dedicated built-in tools (`read`, `write`, `edit`, `shell`, `grep`, `find`, `ls`) rather than giving the model a single shell tool, and it saves context by keeping each **Resident Tool**'s definition small and by sending a tool only when the session can use it.

**The question.** Each request carries every Resident Tool's definition. At 0.2.1 that cost about 1,350 tokens: `grep` 244, `tasks` 205, `memory_search` 171, `find` 152, `ls` 100, `edit` 104, `memory_get` 78, `write` 76, `shell` 56 and `read` 53. Could one `shell` tool, which already reaches everything the others do, replace them?

**What others do (2026-12).** Claude Code keeps Read, Edit and Write, and moved its search tools into the shell on Unix but not on Windows. Codex sends a shell and `apply_patch`. Pi sends four tools in under 1,000 tokens. mini-SWE-agent sends only bash. Anthropic's tool search and Cloudflare's Code Mode cut definitions further by keeping them out of the request until needed.

**Why the dedicated tools stay:**
- **Permissions.** `ask` mode never prompts for `read`, `grep`, `find`, `ls`, `memory_*` or `tool_search`, and `allow-edits` normally passes `write`, `edit` and `rename` but asks for `shell` unless a rule allows it. Below `yolo`, neither the level nor a rule bypasses approval for `.git/` or Quartermaster's permission, config, MCP and extension paths. We check both the original and resolved names, including all planned rename edits. With one shell tool every action would be a command line to classify, which is guesswork, so either every read would prompt or every command would pass.
- **Accuracy.** `edit` replaces exact text and fails loudly when it is missing or not unique; a shell edit through `sed` or a here-string fails quietly, and on Windows PowerShell and Git Bash quote differently.
- **The cost is small.** The definitions are cached with the prompt (pi-ai puts `cache_control` on the last tool), so they are paid at full price once per session, not once per request.

**What changes instead (0.2.2):**
- `grep`, `find`, `ls` and `tasks` lose the words their names and other descriptions already say: `grep`, `find` and `ls` go from about 496 tokens to about 299, the default Resident Tools from about 1,350 to about 1,090.
- `memory_search` and `memory_get` are sent only when the folder has memory at session start: a memory the session may see, or a Handoff of an earlier session in the folder. They are left out otherwise (about 250 tokens), and the prompt preview says so. The sentence that explains them moves from `SYSTEM.md` into `{{memory}}`, so it is sent only with them. A memory written during the session is found from the next one.
- A test pins the default Resident Tools' total. Raising it is a decision, made on purpose in the test, not a side effect of a longer description.

**Rejected:**
- **One shell tool**, for the permission and accuracy reasons above.
- **Provider-native tools** (Anthropic's bash and text editor): about 250–325 and 750–970 tokens, more than ours; one provider only, while sessions run on several (ADR-0008).
- **Merging `ls` into `find`**: about 66 tokens more saved, for a tool the model reaches for by name and a breaking change to `tools.ls` configs. Revisit if the budget is tight again.
- **Code Mode** (the model writes a script against typed tool APIs): too large a change for now; on the roadmap's "Later" list.

**Consequences.** A session in a folder without memory has no way to search Handoffs until it is restarted. Continued sessions send the tool definitions they recorded, as ADR-0006 requires, so a session started before 0.2.2 keeps its memory tools and longer descriptions.
