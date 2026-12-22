# A shell call says what it does, and its card shows that

A command's card showed the command, shortened by rules. Rules can drop a `cd`; they cannot say why a command is run. The developer reads the transcript to follow the work, not to check PowerShell.

## Decisions

- **The model writes it, with the call.** The shell tool takes an optional `summary`, a few plain words ("Run the tests"). No request of its own, about 38 tokens of definition a request and ten or so a call. Asked for in the imperative, so the same words fit while it waits, runs and has ended. Never required: a call without one runs, and its card shows the command as before.
- **The card shows it in place of the command.** The command is on hover, and with its output in the card once opened. The status (running, exit code, waiting for an answer) stays Quartermaster's own.
- **Never where a command is allowed.** The permission prompt, the rules and the workers' prompts show and match the command only. The summary is the model's word, and text it read may have shaped it.
- **Output is closed by default** (`desktop.autoCollapseOutput: true`), while a command runs too. Off, it shows under each command as it comes, as before. A choice already saved is kept.

## Consequences

- At `yolo`, where nothing is asked, a wrong summary can hide what a command did until its card is opened. The record, the Inspector's raw request and `qm run`'s output hold the command.
- A continued session keeps the definitions it recorded, so an older one goes on without summaries.
