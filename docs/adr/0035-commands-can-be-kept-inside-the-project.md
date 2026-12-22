# Commands can be kept inside the project, by Windows' integrity levels

Sessions run commands without asking (ADR-0032), so one mistaken command can delete anything the user can. A setting, `sandbox`, makes Windows refuse writes outside the project.

## Decisions

- **Low integrity.** The shell host lowers its own process to Windows' low integrity level, and what it starts inherits that. Only folders labelled low can be written. No administrator rights, no WSL, no service.
- **Not a write-restricted token:** Node and Bun could not start a child with pipes, and HTTPS failed in curl, Git and PowerShell.
- **Not an AppContainer,** though it alone can block the network: it also blocks reading, so Git and PowerShell 7 were refused until their folders were opened one by one.
- **The project's folder is labelled once,** with the Git folder it commits to when that is elsewhere, and one folder of Quartermaster's own for temporary files and package caches. Windows passes the label down. `sandbox.json` lists what was opened, so `qm sandbox close` can undo it.
- **It fails closed.** Where the sandbox cannot be set up, the command is not run. A drive, or a folder that holds the user's folder, Windows or Quartermaster's own, is never opened.
- **It is the shell's.** The session's shell carries it, so commands, jobs, checks and worktree setup all have it. The file tools already stay in the session's folder.
- **Off by default, and the user's alone.** A project can neither switch it on nor off. A continued session follows today's setting.

## Consequences

- It guards against mistakes, not malice. Reads and the network stay open, and a command can change a script or Git setting in the project that later runs outside.
- Git Bash shares memory between its processes, which Windows refuses at low integrity on some computers (a developer's PC, not GitHub's runners). So a session with `"shell": "bash"` is refused, and Git hooks may fail.
- A folder labelled low can be written by other low-integrity programs too.
- MCP servers, extensions, the language server and the app's Terminal are outside it.
