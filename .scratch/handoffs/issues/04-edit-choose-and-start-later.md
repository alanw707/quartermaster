# 04: Edit the Handoff, choose the model, start later

**What to build:** Before the new session starts, the developer can edit the Handoff in `$EDITOR` (Notepad when unset) and change the provider, model, folder and permission level. A Handoff left unstarted can be started later with `qm run --from <session-id>`. A Handoff starts at most one session.

**Blocked by:** 02

**Status:** not started

**Covers stories:** 17 (edit), 18, 19, 20, 21, 23, 24, 25

- [ ] `qm run` offers `[s]tart · [e]dit · [q]uit`. Edit writes the text to a temporary file, runs `$EDITOR` on it (Notepad when unset), reads it back and shows it again. The temporary file is removed afterwards.
- [ ] Both texts are kept: the drafted one in the old session's drafting turn and `handoff` event, the final one in the new session's `started_from`.
- [ ] Start asks for provider, model, folder and permission level, each defaulting to the old session's. The model list and context limits come from the same sources as `qm models`; ADR-0008 still holds inside each session.
- [ ] `qm run --from <session-id>` reads that session's Handoff and offers the same choices. A session with no Handoff is refused with a clear message.
- [ ] "Start from Handoff" scans for a `started_from` naming the old session and refuses a second start, naming the session already started from it.
- [ ] Tests through `qm run`: `$EDITOR` pointed at a small script that rewrites the file; the edited text in `started_from` and in the first request; starting on another model and on another provider; `--from` on an unstarted Handoff; a second start refused; `--from` on a session with no Handoff.
