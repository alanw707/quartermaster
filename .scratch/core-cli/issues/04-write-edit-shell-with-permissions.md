# 04: Write, edit and shell tools, with permission prompts

**What to build:** The agent can write new files, edit existing ones and run shell commands in PowerShell on Windows. The developer is asked before each write, edit and command, can allow edits without asking while still being asked about commands, and can deny a call so that the model is told and can try another way.

**Blocked by:** 03

**Status:** done

**Covers stories:** 8, 9, 10, 11, 12

- [x] The write tool creates a file; the edit tool changes part of an existing file and fails clearly when the text to replace is not found.
- [x] The shell tool runs a command in PowerShell on Windows in the session's folder and returns its output and exit code, subject to the output cap from ticket 03.
- [x] At the default permission level the developer is asked before every write, edit and command, and sees what will be written or run.
- [x] At the second permission level writes and edits proceed without asking, and commands still ask.
- [x] The permission level is chosen when the session starts and is written to the session record.
- [x] A denied call returns a "denied by user" result to the model, is recorded as denied, and changes nothing on disk.
- [x] Tests cover an approved write, a denied write, an edit at the second level and an approved command, asserting on files on disk and on the session record.

## Comments

**2026-12-08, done.** Notes for later tickets:

- **Permission levels.** `src/permissions.ts`. Two levels, `ask` (default) and `allow-edits`, chosen with `qm run --permissions <level>` and fixed for the session. The level is in `session_start.permissionLevel`. `read` never goes through the check. At `allow-edits`, `write` and `edit` are let through; `shell` always asks. A tool the module does not know is asked about, so a tool added later is not allowed by oversight. There is no "always allow this command" rule and nothing is stored outside the session record.
- **Record events.** One new event, `permission`, with `toolCallId`, `name`, `decision` (`"allowed"` or `"denied"`) and `by` (`"user"`: the developer answered; `"level"`: the session's level allowed it without asking; `"end_of_input"`: stdin had ended, which counts as denied). It sits between the call's `tool_call` and its `tool_result`, and is written before the tool runs. A read has no `permission` event. A denied call still has a `tool_result`, with `isError: true` and text containing "denied by user"; the denial goes through the loop's `beforeToolCall` (`{ block: true, reason }`), so the tool's `execute` is never reached. `permission` is not needed to rebuild a request. `session_start` also gained `shell`, the PowerShell program used.
- **Prompts and stdin.** `src/input.ts` holds `LineReader`, the only reader of the session's stdin. `qm run` makes one and uses it both for turns and, through `SessionOptions.readAnswer`, for permission answers, so whoever asks next gets the next line and no line is buffered where the other cannot see it. Do not read `process.stdin` or `console` anywhere else during a session. Only `y` or `yes` (any case) allows; anything else denies. The prompt (what will be written or run, in full, then `Allow? [y/n] `) goes to stdout through the session's `write`, whether or not stdin is a terminal. Since input may be piped, a test's stdin must carry the answer on the line after the turn that causes the prompt (`"write a file\ny\n"`). A `Session` built without `readAnswer` denies every asked call.
- **Shell.** `src/tools/shell.ts`. PowerShell 7 (`pwsh`) when it is on PATH, otherwise Windows PowerShell 5.1 (`powershell`); `shellProgram()` decides. It runs `<program> -NoLogo -NoProfile -NonInteractive -Command <command>` in the session's folder with stdin closed, so a command cannot take the developer's next line. A short preamble is put before the command to turn off progress output and set the output encoding to UTF-8. The result text starts with `Exit code: N`, so the output cap (which keeps the start) never cuts it off, then stdout, then stderr under a `[stderr]` line; `details.exitCode` holds the code. A non-zero exit is a normal result, not an error result. There is no timeout.
- **For ticket 05 (interrupt).** The shell tool takes the loop's abort signal (third argument of `execute`). On abort it kills the process tree (`killProcessTree`, `taskkill /PID <pid> /T /F` on Windows) and throws "The command was interrupted...", which the loop turns into an error result. Checked by hand: a `ping -n 60` started through the tool was gone, with its shell, about 300 ms after the abort. It is not covered by a test, because nothing passes a signal to `runAgentLoop` yet; ticket 05 has to do that and add the test. A permission prompt waiting for an answer does not watch the signal either: `decide` in `src/permissions.ts` would need to race the answer against it. A command that leaves a background process holding its output pipes would keep the tool waiting until that process ends.
- **Write and edit.** Both stay inside the session's folder (`resolveInFolder`). Write makes missing parent folders and replaces an existing file whole. Edit needs `oldText` to occur exactly once: not found, or found more than once, is an error result and the file is left alone. Matching is exact, so a file with CRLF line endings needs `\r\n` in `oldText`; there is no line-ending normalising.
- **Changed test.** `test/tools.test.ts` had a test that the unbuilt write tool says "not available". It now answers the prompt with `y` and checks that the file was written; the fixed-tool-set assertions are unchanged. `src/tools/pending.ts` is deleted.
- **Usage text.** `--permissions` is in `qm help`. `--tool-output-cap` still is not.
