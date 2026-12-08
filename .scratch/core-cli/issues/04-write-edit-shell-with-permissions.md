# 04: Write, edit and shell tools, with permission prompts

**What to build:** The agent can write new files, edit existing ones and run shell commands in PowerShell on Windows. The developer is asked before each write, edit and command, can allow edits without asking while still being asked about commands, and can deny a call so that the model is told and can try another way.

**Blocked by:** 03

**Status:** ready-for-agent

**Covers stories:** 8, 9, 10, 11, 12

- [ ] The write tool creates a file; the edit tool changes part of an existing file and fails clearly when the text to replace is not found.
- [ ] The shell tool runs a command in PowerShell on Windows in the session's folder and returns its output and exit code, subject to the output cap from ticket 03.
- [ ] At the default permission level the developer is asked before every write, edit and command, and sees what will be written or run.
- [ ] At the second permission level writes and edits proceed without asking, and commands still ask.
- [ ] The permission level is chosen when the session starts and is written to the session record.
- [ ] A denied call returns a "denied by user" result to the model, is recorded as denied, and changes nothing on disk.
- [ ] Tests cover an approved write, a denied write, an edit at the second level and an approved command, asserting on files on disk and on the session record.
