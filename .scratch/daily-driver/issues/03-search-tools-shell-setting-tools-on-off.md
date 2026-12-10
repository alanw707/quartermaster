# 03: Search tools, the shell setting, tools on and off

**What to build:**

- **Search tools.** Three read-only tools, written in TypeScript with no external binaries:
  - `grep`: regex over file contents, with optional glob filter and context lines;
  - `find`: glob over paths;
  - `ls`: one folder, with sizes and types.

  They are confined to the session's folder, respect `.gitignore`, are capped by the tool output cap, and never ask permission.
- **Shell setting.** The shell tool takes its shell from settings: `powershell` (default) or `bash`, meaning Git Bash found through Git for Windows. Its description and the system prompt's `{{shell}}` follow the choice.
- **Tools on and off.** Settings can turn any built-in tool off.

**Blocked by:** 01

**Status:** todo

**Covers stories:** 16–19

- [ ] `grep` returns `path:line: text` lines, sorted by path. `find` returns paths. `ls` returns entries with `/` on folders. Each says when it was cut off by the cap.
- [ ] A path outside the folder (`..`, absolute or symlinked out) is refused with a clear tool error.
- [ ] `.gitignore` files (nested ones too) and `.git/` are skipped. A setting can turn that off.
- [ ] The permission check treats the three as read-only, as `read` is. No prompt appears even at `ask`.
- [ ] `shell: "bash"` runs commands through Git Bash. When Git Bash is not found, session start fails with a message saying what to install or set.
- [ ] A tool turned off is absent from the request's tool definitions. The set stays fixed for the session (ADR-0006).
- [ ] Tests:
  - fixture folders with nested `.gitignore` and an escaping path;
  - the cap;
  - no permission prompt;
  - Git Bash running a command (skipped when it is absent);
  - a tool turned off being missing from the first request.
