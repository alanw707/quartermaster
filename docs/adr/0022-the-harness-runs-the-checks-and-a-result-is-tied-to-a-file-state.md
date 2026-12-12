# The harness runs the checks, and a result is tied to a file state

A model saying it is done and the work being verified are two different things. The model ran tests when it remembered to, nothing read the result, a failure already there before the session looked like one the session caused, and a pass before a later edit still read as a pass.

## Decisions

- **Checks are named in the layered config** (ADR-0012): `checks` is the list itself, or a section `{ list, baseline, tellModel, knownFailures }`; each check is `{ name, command, required = true, timeoutSeconds = 600, format = "none" }`, and `acceptance` holds criteria in words. The list merges by name across the layers: a user's check runs in every project, a project's check of the same name replaces it. A bad entry stops the session with an error naming the file and the check (`src/checks/config.ts`).
- **The harness runs them, not the model**: on `/verify`, the Verify button and `qm run`'s `/verify`, between turns (`Session.runChecks`). Each runs in the session's shell and folder as the shell tool runs a command (same program and preamble, stdin closed, the process tree killed on its timeout or an interrupt; `src/checks/run.ts`).
- **Under the same permission check as a shell call**: each check is decided as `shell` with its command; a check the level and rules would ask about asks, in the app's prompt or on the terminal, and "always" saves a shell rule as for a call. The decision is kept in the result (`permission`, with `how`), not as a `permission` event, since no tool call is made.
- **Each result is a `check_run` event**: `{ name, command, exitCode?, timedOut?, skipped?, missing?, durationMs, outputRef?, tail?, fileState, head, baseline?, permission }`. The whole output goes to the session's Output Store (milestone seven), named by its SHA-256 (`outputRef`); the event carries the last lines (`tail`).
- **A result is tied to a file state.** `fileState` is the SHA-256 over HEAD and, sorted by path, each path the session changed with its content after its last `file_changed`. A result whose state is not the current one is **stale**: a pass before the last edit never reads as a pass now.
- **The baseline**: a new session runs its required checks on the starting state before its first turn (`checks.baseline`, default on), recorded with `baseline: true`, so a failure already there is never blamed on the session.
- **The verdict is pure** (`verdict(events)`, `src/checks/verdict.ts`): per check pass / fail-new / fail-known / fail-preexisting / timeout / skipped / missing / stale, and **verified** only when every required check passes on the current state (a failure named in `checks.knownFailures` excepted).

## Considered Options

- **Let the model run the checks through `shell` and read its words.** Rejected: verification would depend on the model remembering, and its claim is the thing being checked.
- **A file of its own for the checks.** Rejected: the layered config already holds a project's settings, its layers and its errors.
- **Tie a result to a time or a turn.** Rejected: an edit within the turn, or by the shell, would leave an old pass standing; the files' state is what a result is about.
- **Record each check's decision as a `permission` event.** Rejected: those answer tool calls, and a check is none; the decision travels with its result.

## Consequences

- `check_run` is not a message: it changes nothing sent, and the rebuild check (ADR-0013) passes as before. Telling the model the results is a recorded notice of its own (ticket 03).
- The baseline runs at the first turn, not when the session is made, so a session that is only opened runs nothing, and under `ask` its prompts come when the developer is there.
- Files the developer changes outside the session are not in `fileState`: only the session's own changes and HEAD are. A result can read as current after such an edit.
- A check is "missing" when the shell says its first word is not a command (PowerShell's "is not recognized", bash's exit 127); a check whose own output says so may be misread.
