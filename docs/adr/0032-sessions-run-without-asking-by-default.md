# Sessions run without asking by default

A new session asked before every write, edit and command. The owner decided that a session should instead just work, as Pi's does, and that the app should not offer a choice of levels.

## Decisions

- **The default permission level is `yolo`.** Every write, edit and command runs unasked, in the app and in `qm run`.
- **The app has no level picker.** New session and the Handoff panel say in one line what the level is. Settings lists `permissionLevel` only when a file sets it, so it can be cleared.
- **A level someone set still holds.** `ask` and `allow-edits` stay in the settings file and `--permissions`: an update must not switch off a protection somebody chose. A project can still lower the level, never raise it, and a session or Handoff keeps the level it was recorded with.
- **Read-only workers stay read-only.** Their limit is the job's, not the level's.

## Consequences

- Commands run with the user's full permissions and there is no sandbox. Text the model reads (a cloned repository, a page) can lead it to run something harmful with nobody asked. The protected paths, which hold below `yolo`, do not hold by default.
- A command sandbox matters more than it did, and is the way to win that protection back without prompts.
